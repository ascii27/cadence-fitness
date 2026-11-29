"""Eva in a multi-user world: owner by default, ?user_id=, coached-only; outbox gating."""
from __future__ import annotations

from sqlalchemy import select

from app.db import SessionLocal
from app.models import OutboxEvent, User
from tests.conftest import make_user_client

DAYS = [{"day_of_week": "monday", "session_type": "run", "label": "Eva Run", "duration_minutes": 30}]


def _set_coached(user_id: str, on: bool = True):
    db = SessionLocal()
    try:
        db.get(User, user_id).eva_coached = on
        db.commit()
    finally:
        db.close()


def _events():
    db = SessionLocal()
    try:
        return db.execute(select(OutboxEvent)).scalars().all()
    finally:
        db.close()


def test_eva_defaults_to_owner(client, auth_client, eva_headers):
    r = client.put("/api/routine", json={"reason": "x", "days": DAYS}, headers=eva_headers)
    assert r.status_code == 200
    assert auth_client.get("/api/routine/current").json()["reason"] == "x"
    assert client.get("/api/state", headers=eva_headers).status_code == 200


def test_eva_rejects_non_coached_user(client, eva_headers):
    other = make_user_client()
    uid = other.user["user_id"]
    for resp in (
        client.put(f"/api/routine?user_id={uid}", json={"days": DAYS}, headers=eva_headers),
        client.patch(f"/api/goals?user_id={uid}", json={"goals": ["x"]}, headers=eva_headers),
        client.get(f"/api/state?user_id={uid}", headers=eva_headers),
    ):
        assert resp.status_code == 403


def test_eva_unknown_user_404(client, eva_headers):
    assert client.get("/api/state?user_id=nope", headers=eva_headers).status_code == 404


def test_eva_targets_coached_user_by_id(client, auth_client, eva_headers):
    other = make_user_client()
    uid = other.user["user_id"]
    _set_coached(uid)
    r = client.put(f"/api/routine?user_id={uid}", json={"reason": "for other", "days": DAYS}, headers=eva_headers)
    assert r.status_code == 200
    assert other.get("/api/routine/current").json()["reason"] == "for other"
    # Owner untouched.
    assert auth_client.get("/api/routine/current").json()["version"] == 1
    client.patch(f"/api/goals?user_id={uid}", json={"goals": ["g1"]}, headers=eva_headers)
    assert other.get("/api/goals").json()["goals"] == ["g1"]


def test_user_can_edit_own_goals_and_constraints_merge(user_client):
    before = user_client.get("/api/goals").json()["constraints"]
    r = user_client.patch("/api/goals", json={"goals": ["fat_loss"], "constraints": {"days_per_week": 3}})
    assert r.status_code == 200
    assert r.json()["updated_by"] == "user"
    after = r.json()["constraints"]
    assert after["days_per_week"] == 3
    for k, v in before.items():
        assert after[k] == v


def test_outbox_only_for_coached_users(auth_client):
    other = make_user_client()
    other.post("/api/sessions/log", json={"status": "completed", "duration_minutes": 10, "session_date": "2026-07-02"})
    other.put("/api/vitals/2026-07-02", json={"weight_kg": 70})
    assert _events() == []

    auth_client.post("/api/sessions/log", json={"status": "completed", "duration_minutes": 10, "session_date": "2026-07-02"})
    events = _events()
    assert [e.event_type for e in events] == ["workout_logged"]
    owner_id = auth_client.get("/api/auth/me").json()["user_id"]
    assert events[0].user_id == owner_id
    assert events[0].payload["user_id"] == owner_id
    assert events[0].payload["source"] == "manual"


def test_coaching_flag_turns_events_on():
    other = make_user_client()
    _set_coached(other.user["user_id"])
    other.put("/api/vitals/2026-07-02", json={"weight_kg": 70})
    assert [e.event_type for e in _events()] == ["health_logged"]
