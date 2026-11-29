"""API bearer tokens: auth, logout/revoke, expiry, sliding renewal, dev-login."""
from __future__ import annotations

from datetime import timedelta

from app.db import SessionLocal
from app.models import ApiToken, utcnow
from app.services.tokens import hash_token
from tests.conftest import make_user_client


def _token(c) -> str:
    return c.headers["Authorization"].split(" ", 1)[1]


def test_bearer_token_authenticates(user_client):
    r = user_client.get("/api/auth/me")
    assert r.status_code == 200
    assert r.json()["onboarded"] is False


def test_unknown_token_401(client):
    r = client.get("/api/auth/me", headers={"Authorization": "Bearer cad_nope"})
    assert r.status_code == 401


def test_eva_key_is_not_a_user(client, eva_headers):
    assert client.get("/api/sessions/today", headers=eva_headers).status_code == 401


def test_logout_revokes_presented_token(user_client):
    assert user_client.post("/api/auth/logout").status_code == 200
    assert user_client.get("/api/auth/me").status_code == 401


def test_only_hash_is_stored(user_client):
    raw = _token(user_client)
    db = SessionLocal()
    try:
        assert db.get(ApiToken, raw) is None
        assert db.get(ApiToken, hash_token(raw)) is not None
    finally:
        db.close()


def test_expired_token_rejected(user_client):
    db = SessionLocal()
    try:
        tok = db.get(ApiToken, hash_token(_token(user_client)))
        tok.expires_at = utcnow() - timedelta(seconds=1)
        db.commit()
    finally:
        db.close()
    assert user_client.get("/api/auth/me").status_code == 401


def test_sliding_expiry_extends_at_most_daily(user_client):
    h = hash_token(_token(user_client))
    db = SessionLocal()
    try:
        tok = db.get(ApiToken, h)
        tok.last_used_at = utcnow() - timedelta(days=2)
        tok.expires_at = utcnow() + timedelta(days=5)
        db.commit()
    finally:
        db.close()
    user_client.get("/api/auth/me")
    db = SessionLocal()
    try:
        tok = db.get(ApiToken, h)
        assert tok.expires_at > utcnow() + timedelta(days=170)
        first = tok.expires_at
    finally:
        db.close()
    user_client.get("/api/auth/me")  # same day → no rewrite
    db = SessionLocal()
    try:
        assert db.get(ApiToken, h).expires_at == first
    finally:
        db.close()


def test_dev_login_default_is_owner_and_fresh_is_new(owner_id):
    owner = make_user_client(fresh=False)
    assert owner.get("/api/auth/me").json()["user_id"] == owner_id
    fresh = make_user_client(fresh=True)
    assert fresh.get("/api/auth/me").json()["user_id"] != owner_id


def test_dev_login_disabled_in_prod(client, monkeypatch):
    from app.config import get_settings

    monkeypatch.setattr(get_settings(), "dev_auth_bypass", False)
    assert client.post("/api/auth/dev-login").status_code == 404


def test_web_cookie_maps_to_owner(auth_client, owner_id):
    assert auth_client.get("/api/auth/me").json()["user_id"] == owner_id
    assert auth_client.get("/api/auth/me").json()["email"] == "test@example.com"
