"""Sign in with Apple: verify identity tokens against Apple's JWKS."""
from __future__ import annotations

import time

import httpx
from joserfc import jwt
from joserfc.errors import JoseError
from joserfc.jwk import KeySet

from ..config import Settings

APPLE_ISSUER = "https://appleid.apple.com"
JWKS_TTL_SECONDS = 24 * 60 * 60

_cache: dict = {"keys": None, "fetched_at": 0.0}


class AppleTokenInvalid(Exception):
    pass


async def fetch_jwks(settings: Settings) -> dict:
    """Download Apple's public keys. Patched in tests."""
    async with httpx.AsyncClient(timeout=10.0) as client:
        resp = await client.get(settings.apple_jwks_url)
        resp.raise_for_status()
        return resp.json()


def clear_cache() -> None:
    _cache["keys"] = None
    _cache["fetched_at"] = 0.0


async def _keys(settings: Settings, force: bool = False) -> dict:
    fresh = time.monotonic() - _cache["fetched_at"] < JWKS_TTL_SECONDS
    if force or _cache["keys"] is None or not fresh:
        _cache["keys"] = await fetch_jwks(settings)
        _cache["fetched_at"] = time.monotonic()
    return _cache["keys"]


def _kid(token: str) -> str | None:
    import base64
    import json

    try:
        header_b64 = token.split(".")[0]
        header_b64 += "=" * (-len(header_b64) % 4)
        return json.loads(base64.urlsafe_b64decode(header_b64)).get("kid")
    except Exception:  # noqa: BLE001
        return None


async def verify_identity_token(token: str, settings: Settings) -> dict:
    """Return the verified claims (sub, email, ...) or raise AppleTokenInvalid."""
    jwks = await _keys(settings)
    kid = _kid(token)
    if kid and not any(k.get("kid") == kid for k in jwks.get("keys", [])):
        # Apple rotated keys since we cached them.
        jwks = await _keys(settings, force=True)
    registry = jwt.JWTClaimsRegistry(
        iss={"essential": True, "value": APPLE_ISSUER},
        aud={"essential": True, "value": settings.apple_bundle_id},
        exp={"essential": True},
        sub={"essential": True},
    )
    try:
        decoded = jwt.decode(token, KeySet.import_key_set(jwks), algorithms=["RS256"])
        registry.validate(decoded.claims)
    except (JoseError, ValueError) as exc:
        raise AppleTokenInvalid(str(exc) or type(exc).__name__) from exc
    return dict(decoded.claims)
