"""Sign in with Apple: JWT verification, user creation, owner claim, tokens."""
from __future__ import annotations

import time

import pytest
from joserfc import jwt
from joserfc.jwk import KeySet, RSAKey

import app.services.apple as apple_mod
from app.db import SessionLocal
from app.models import Goals, Routine, User

BUNDLE = "com.ascii27.cadence"
KEY = RSAKey.generate_key(2048, parameters={"kid": "test-kid"})
OTHER_KEY = RSAKey.generate_key(2048, parameters={"kid": "test-kid"})


def _jwks(*keys):
    return KeySet(list(keys)).as_dict(private=False)


@pytest.fixture(autouse=True)
def patched_jwks(monkeypatch):
    calls = {"n": 0, "jwks": _jwks(KEY)}

    async def fake_fetch(settings):
        calls["n"] += 1
        return calls["jwks"]

    monkeypatch.setattr(apple_mod, "fetch_jwks", fake_fetch)
    return calls


def make_token(key=KEY, kid="test-kid", **overrides) -> str:
    now = int(time.time())
    claims = {
        "iss": "https://appleid.apple.com",
        "aud": BUNDLE,
        "exp": now + 600,
        "iat": now,
        "sub": "001234.apple-sub",
        "email": "someone@privaterelay.appleid.com",
    }
    claims.update(overrides)
    claims = {k: v for k, v in claims.items() if v is not None}
    return jwt.encode({"alg": "RS256", "kid": kid}, claims, key)


def _sign_in(client, token, full_name=None):
    body = {"identity_token": token}
    if full_name:
        body["full_name"] = full_name
    return client.post("/api/auth/apple", json=body)


def test_new_user_created_with_seed_and_not_onboarded(client):
    r = _sign_in(client, make_token(), full_name="Ada Lovelace")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["token"].startswith("cad_")
    assert body["user"]["onboarded"] is False
    assert body["user"]["eva_coached"] is False
    assert body["user"]["display_name"] == "Ada Lovelace"

    db = SessionLocal()
    try:
        user = db.get(User, body["user"]["user_id"])
        assert user.apple_sub == "001234.apple-sub"
        routine = db.query(Routine).filter(Routine.user_id == user.user_id).one()
        assert routine.version == 1 and routine.source == "seed" and routine.is_current
        assert db.query(Goals).filter(Goals.user_id == user.user_id).count() == 1
    finally:
        db.close()


def test_token_authenticates_and_me_returns_user(client):
    body = _sign_in(client, make_token()).json()
    r = client.get("/api/auth/me", headers={"Authorization": f"Bearer {body['token']}"})
    assert r.status_code == 200
    assert r.json()["user_id"] == body["user"]["user_id"]


def test_same_sub_signs_into_same_user(client):
    a = _sign_in(client, make_token()).json()
    b = _sign_in(client, make_token(email=None)).json()  # Apple omits email later
    assert a["user"]["user_id"] == b["user"]["user_id"]
    assert a["token"] != b["token"]


def test_owner_claimed_by_owner_email(client, owner_id):
    r = _sign_in(client, make_token(sub="owner-sub", email="TEST@example.com"))
    assert r.status_code == 200
    user = r.json()["user"]
    assert user["user_id"] == owner_id
    assert user["onboarded"] is True  # migrated owner skips onboarding
    assert user["eva_coached"] is True
    # A later sign-in finds the owner by sub.
    again = _sign_in(client, make_token(sub="owner-sub", email=None)).json()
    assert again["user"]["user_id"] == owner_id


def test_owner_cannot_be_claimed_twice(client, owner_id):
    _sign_in(client, make_token(sub="owner-sub", email="test@example.com"))
    other = _sign_in(client, make_token(sub="another-sub", email="test@example.com")).json()
    assert other["user"]["user_id"] != owner_id


@pytest.mark.parametrize(
    "token_kwargs",
    [
        {"aud": "com.someone.else"},
        {"iss": "https://evil.example.com"},
        {"exp": int(time.time()) - 60},
        {"key": OTHER_KEY},
    ],
    ids=["wrong-aud", "wrong-iss", "expired", "bad-signature"],
)
def test_invalid_tokens_rejected(client, token_kwargs):
    r = _sign_in(client, make_token(**token_kwargs))
    assert r.status_code == 401


def test_garbage_token_rejected(client):
    assert _sign_in(client, "not-a-jwt").status_code == 401


def test_jwks_cached_and_refetched_on_unknown_kid(client, patched_jwks):
    _sign_in(client, make_token())
    _sign_in(client, make_token())
    assert patched_jwks["n"] == 1  # cached
    rotated = RSAKey.generate_key(2048, parameters={"kid": "rotated"})
    patched_jwks["jwks"] = _jwks(KEY, rotated)
    r = _sign_in(client, make_token(key=rotated, kid="rotated", sub="x"))
    assert r.status_code == 200
    assert patched_jwks["n"] == 2


def test_rate_limited_per_ip(client, monkeypatch):
    from app.config import get_settings

    monkeypatch.setattr(get_settings(), "apple_auth_rate_per_minute", 3)
    codes = [_sign_in(client, "x").status_code for _ in range(4)]
    assert codes[:3] == [401, 401, 401]
    assert codes[3] == 429
