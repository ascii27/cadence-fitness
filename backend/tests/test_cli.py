"""Admin CLI: link a Hide-My-Email sign-in to the owner record; coaching flag."""
from __future__ import annotations

import pytest

from app.cli import _set_coached, claim_owner
from app.db import SessionLocal
from app.models import User
from app.services.users import create_user, get_owner


def test_claim_owner_moves_apple_identity_and_deletes_stub(owner_id):
    db = SessionLocal()
    try:
        stub = create_user(db, apple_sub="hidden-sub", email="xyz@privaterelay.appleid.com", display_name="M")
        claim_owner(db, stub.user_id)
        assert db.get(User, stub.user_id) is None
        owner = get_owner(db)
        assert owner.user_id == owner_id and owner.apple_sub == "hidden-sub"
    finally:
        db.close()


def test_claim_owner_refuses_user_with_data(user_client):
    user_client.put("/api/vitals/2026-07-01", json={"weight_kg": 70})
    db = SessionLocal()
    try:
        with pytest.raises(ValueError):
            claim_owner(db, user_client.user["user_id"])
    finally:
        db.close()


def test_set_coached(user_client):
    db = SessionLocal()
    try:
        assert _set_coached(db, user_client.user["user_id"], "on") == 0
        db.expire_all()
        assert db.get(User, user_client.user["user_id"]).eva_coached is True
    finally:
        db.close()
