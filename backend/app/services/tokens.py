"""API bearer tokens: opaque random strings; only their SHA-256 is stored."""
from __future__ import annotations

import hashlib
import secrets
from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..models import ApiToken, User, utcnow

TOKEN_PREFIX = "cad_"
# Sliding expiry is extended at most this often, to avoid a write per request.
_SLIDE_EVERY = timedelta(days=1)


def hash_token(raw: str) -> str:
    return hashlib.sha256(raw.encode()).hexdigest()


def issue_token(db: Session, user: User) -> str:
    """Create a token for `user`, returning the raw value (shown once). Commits."""
    raw = TOKEN_PREFIX + secrets.token_urlsafe(32)
    now = utcnow()
    db.add(
        ApiToken(
            token_hash=hash_token(raw),
            user_id=user.user_id,
            created_at=now,
            last_used_at=now,
            expires_at=now + timedelta(days=get_settings().api_token_ttl_days),
        )
    )
    db.commit()
    return raw


def resolve_token(db: Session, raw: str) -> User | None:
    """Return the token's user if it is valid, sliding its expiry forward."""
    tok = db.get(ApiToken, hash_token(raw))
    now = utcnow()
    if tok is None or tok.revoked_at is not None or tok.expires_at <= now:
        return None
    if tok.last_used_at is None or now - tok.last_used_at >= _SLIDE_EVERY:
        tok.last_used_at = now
        tok.expires_at = now + timedelta(days=get_settings().api_token_ttl_days)
        db.commit()
    return db.get(User, tok.user_id)


def revoke_token(db: Session, raw: str) -> bool:
    tok = db.get(ApiToken, hash_token(raw))
    if tok is None or tok.revoked_at is not None:
        return False
    tok.revoked_at = utcnow()
    db.commit()
    return True


def revoke_all(db: Session, user_id: str) -> None:
    now = utcnow()
    for tok in db.execute(
        select(ApiToken).where(ApiToken.user_id == user_id, ApiToken.revoked_at.is_(None))
    ).scalars():
        tok.revoked_at = now
    db.commit()
