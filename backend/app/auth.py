"""Authentication.

* App users: Sign in with Apple → opaque API bearer token (`Authorization: Bearer cad_…`).
* Web app (until retired): Google OAuth session cookie, mapped to the owner user.
* Eva: a static bearer key, matched exactly before any token lookup. Eva acts on a
  target user (`?user_id=`, default the owner) who must be `eva_coached`.
* hermes (ASC-63): a separate read-only key that opens only the GET-only
  `/api/hermes/*` feeds, so a leaked copy cannot write. Same user targeting as Eva.
"""
from __future__ import annotations

import hmac
import logging

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import JSONResponse, RedirectResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from .config import Settings, get_settings
from .db import get_db
from .models import User
from .schemas import AppleAuthIn, AuthOut, DevLoginIn, UserOut
from .services import apple, tokens
from .services.ratelimit import apple_limiter
from .services.users import create_user, ensure_owner, get_owner

log = logging.getLogger("cadence.auth")

router = APIRouter(prefix="/api/auth", tags=["auth"])

_oauth = None


def _get_oauth(settings: Settings):
    """Lazily build an Authlib OAuth client if Google credentials are present."""
    global _oauth
    if _oauth is not None:
        return _oauth
    if not settings.google_client_id or not settings.google_client_secret:
        return None
    from authlib.integrations.starlette_client import OAuth

    oauth = OAuth()
    oauth.register(
        name="google",
        client_id=settings.google_client_id,
        client_secret=settings.google_client_secret,
        server_metadata_url="https://accounts.google.com/.well-known/openid-configuration",
        client_kwargs={"scope": "openid email profile"},
    )
    _oauth = oauth
    return _oauth


# ---- Helpers ----
def _bearer(request: Request) -> str | None:
    auth = request.headers.get("authorization", "")
    if auth[:7].lower() == "bearer ":
        return auth[7:].strip() or None
    return None


def _is_eva(raw: str | None, settings: Settings) -> bool:
    return bool(settings.eva_app_key and raw and hmac.compare_digest(raw, settings.eva_app_key))


def _is_hermes_reader(raw: str | None, settings: Settings) -> bool:
    return bool(settings.hermes_read_key and raw and hmac.compare_digest(raw, settings.hermes_read_key))


def _unauthorized(detail: str = "Not authenticated") -> HTTPException:
    return HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=detail)


def _user_from_request(request: Request, db: Session, settings: Settings) -> User | None:
    raw = _bearer(request)
    if raw is not None:
        if _is_eva(raw, settings):
            return None  # Eva is not a user
        return tokens.resolve_token(db, raw)
    # Legacy web session cookie → owner (single-user web app).
    if "session" in request.scope and request.session.get("email"):
        return get_owner(db)
    return None


# ---- Dependencies ----
def require_user(
    request: Request,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> User:
    """Return the signed-in user or raise 401."""
    user = _user_from_request(request, db, settings)
    if user is None:
        raise _unauthorized()
    return user


def require_eva(request: Request, settings: Settings = Depends(get_settings)) -> bool:
    """Validate the Eva bearer key on inbound integration endpoints.

    No key configured → 503: the Eva routes are closed, never open.
    """
    if not settings.eva_app_key:
        raise HTTPException(status_code=503, detail="Eva access is not configured")
    if not _is_eva(_bearer(request), settings):
        raise _unauthorized("Invalid Eva key")
    return True


def eva_target_user(
    _: bool = Depends(require_eva),
    user_id: str | None = Query(default=None, description="Target user; defaults to the owner"),
    db: Session = Depends(get_db),
) -> User:
    """The user Eva is acting on: `?user_id=` or, by default, the owner."""
    user = db.get(User, user_id) if user_id else get_owner(db)
    if user is None:
        raise HTTPException(status_code=404, detail="User not found")
    if not user.eva_coached:
        raise HTTPException(status_code=403, detail="User is not coached by Eva")
    return user


def require_reader(request: Request, settings: Settings = Depends(get_settings)) -> bool:
    """The hermes read-only key, or the Eva key, on the `/api/hermes/*` feeds.

    Neither key configured → 503: closed, never open.
    """
    if not settings.hermes_read_key and not settings.eva_app_key:
        raise HTTPException(status_code=503, detail="hermes access is not configured")
    raw = _bearer(request)
    if not (_is_hermes_reader(raw, settings) or _is_eva(raw, settings)):
        raise _unauthorized("Invalid hermes key")
    return True


def reader_target_user(
    _: bool = Depends(require_reader),
    user_id: str | None = Query(default=None, description="Target user; defaults to the owner"),
    db: Session = Depends(get_db),
) -> User:
    """The user a hermes feed reads: same rule as Eva (owner by default, coached only)."""
    return eva_target_user(True, user_id, db)


def require_user_or_eva(
    request: Request,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> str:
    """Allow either a signed-in user or Eva (for shared read-only resources)."""
    if _is_eva(_bearer(request), settings):
        return "eva"
    user = _user_from_request(request, db, settings)
    if user is None:
        raise _unauthorized()
    return user.user_id


def _client_ip(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for")
    if fwd:
        return fwd.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


# ---- Sign in with Apple ----
@router.post("/apple", response_model=AuthOut)
async def apple_sign_in(
    body: AppleAuthIn,
    request: Request,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> AuthOut:
    if not apple_limiter.allow(_client_ip(request), settings.apple_auth_rate_per_minute):
        raise HTTPException(status_code=429, detail="Too many sign-in attempts")
    try:
        claims = await apple.verify_identity_token(body.identity_token, settings)
    except apple.AppleTokenInvalid as exc:
        raise _unauthorized(f"Invalid Apple identity token: {exc}")

    sub = str(claims["sub"])
    email = (claims.get("email") or "").strip().lower() or None
    full_name = (body.full_name or "").strip() or None

    user = db.execute(select(User).where(User.apple_sub == sub)).scalars().first()
    if user is None:
        owner_email = settings.owner_email.strip().lower()
        owner = get_owner(db)
        if owner is not None and owner.apple_sub is None and owner_email and email == owner_email:
            owner.apple_sub = sub
            if full_name and not owner.display_name:
                owner.display_name = full_name
            db.commit()
            user = owner
            log.info("Owner %s claimed by Apple sign-in", owner.user_id)
        else:
            user = create_user(db, apple_sub=sub, email=email, display_name=full_name)
            log.warning(
                "New user %s signed up via Apple (email=%s). To link this sign-in to the owner "
                "record instead: uv run python -m app.cli claim-owner %s",
                user.user_id, email, user.user_id,
            )
    elif email and not user.email:
        user.email = email
        db.commit()

    token = tokens.issue_token(db, user)
    return AuthOut(token=token, user=UserOut.from_user(user))


# ---- Google OAuth (web app; removed when the web app retires) ----
@router.get("/login")
async def login(request: Request, settings: Settings = Depends(get_settings)):
    oauth = _get_oauth(settings)
    if oauth is None:
        raise HTTPException(status_code=503, detail="Google OAuth is not configured")
    redirect_uri = f"{settings.public_base_url}/api/auth/google/callback"
    return await oauth.google.authorize_redirect(request, redirect_uri)


@router.get("/google/callback")
async def google_callback(request: Request, settings: Settings = Depends(get_settings)):
    oauth = _get_oauth(settings)
    if oauth is None:
        raise HTTPException(status_code=503, detail="Google OAuth is not configured")
    token = await oauth.google.authorize_access_token(request)
    userinfo = token.get("userinfo") or {}
    email = (userinfo.get("email") or "").lower()
    if not email or (settings.allowed_email_set and email not in settings.allowed_email_set):
        raise HTTPException(status_code=403, detail="Email not allowed")
    request.session["email"] = email
    return RedirectResponse(url="/")


@router.post("/dev-login", response_model=AuthOut)
async def dev_login(
    request: Request,
    body: DevLoginIn | None = None,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    """Sign in without Apple/Google. Available only when dev_auth_bypass is on.

    Default: the owner user (also sets the web session cookie). `fresh: true`
    creates a brand-new user to exercise onboarding (bearer token only).
    """
    if not settings.dev_auth_bypass:
        raise HTTPException(status_code=404, detail="Not found")
    if body is not None and body.fresh:
        user = create_user(db, display_name=None)
    else:
        user = ensure_owner(db)
        request.session["email"] = user.email or next(iter(settings.allowed_email_set), "dev@example.com")
    token = tokens.issue_token(db, user)
    return AuthOut(token=token, user=UserOut.from_user(user))


@router.get("/me", response_model=UserOut)
async def me(user: User = Depends(require_user)) -> UserOut:
    return UserOut.from_user(user)


@router.post("/logout")
async def logout(request: Request, db: Session = Depends(get_db)):
    raw = _bearer(request)
    if raw is not None:
        tokens.revoke_token(db, raw)
    if "session" in request.scope:
        request.session.clear()
    return JSONResponse({"ok": True})


def acting_user(
    request: Request,
    user_id: str | None = Query(default=None, description="Eva only: target user; defaults to the owner"),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> User:
    """The signed-in user, or — with the Eva key — the coached user Eva acts on.

    Used by endpoints both the app and Eva call (the food log). A user token
    ignores `user_id`: a user only ever acts on their own data.
    """
    if _is_eva(_bearer(request), settings):
        return eva_target_user(True, user_id, db)
    return require_user(request, db, settings)
