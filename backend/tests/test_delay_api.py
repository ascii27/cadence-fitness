"""Delay feature: HTTP endpoints, _build_day fields, and outbox events.

Dates are driven with a client-supplied `today` (via ?date= on /today and the
`today` field on POST /delay) so eligibility is deterministic regardless of the
server's real clock. Seed routine: Thu=run, Fri=strength, Tue=rest.
"""
from __future__ import annotations

from sqlalchemy import select

from app.db import SessionLocal
from app.models import OutboxEvent

THU = "2026-07-02"
FRI = "2026-07-03"
TUE = "2026-07-07"


def _outbox_types():
    db = SessionLocal()
    try:
        return [e.event_type for e in db.execute(select(OutboxEvent)).scalars().all()]
    finally:
        db.close()


def test_day_reports_can_delay_for_eligible_workout(auth_client):
    body = auth_client.get(f"/api/sessions/today?date={THU}").json()
    assert body["can_delay"] is True
    assert body["delay"] is None


def test_delay_empties_source_and_moves_to_target(auth_client):
    r = auth_client.post("/api/sessions/delay", json={"session_date": THU, "today": THU})
    assert r.status_code == 200
    data = r.json()
    assert data["session_date"] == THU
    assert data["session"]["is_rest"] is True
    assert data["delay"]["direction"] == "away"
    assert data["delay"]["to_date"] == FRI
    assert data["can_delay"] is False

    fri = auth_client.get(f"/api/sessions/today?date={FRI}").json()
    assert fri["session"]["session_type"] == "run"
    assert fri["session"]["label"] == "Easy Run"
    assert fri["delay"]["direction"] == "incoming"
    assert fri["can_delay"] is False


def test_delay_rejects_rest_day(auth_client):
    r = auth_client.post("/api/sessions/delay", json={"session_date": TUE, "today": TUE})
    assert r.status_code == 409


def test_delay_rejects_chaining(auth_client):
    auth_client.post("/api/sessions/delay", json={"session_date": THU, "today": THU})
    r = auth_client.post("/api/sessions/delay", json={"session_date": FRI, "today": THU})
    assert r.status_code == 409


def test_undo_restores_and_second_undo_404(auth_client):
    r = auth_client.post("/api/sessions/delay", json={"session_date": THU, "today": THU})
    delay_id = r.json()["delay"]["delay_id"]

    d = auth_client.delete(f"/api/sessions/delay/{delay_id}")
    assert d.status_code == 200
    assert d.json()["session"]["session_type"] == "run"

    restored = auth_client.get(f"/api/sessions/today?date={FRI}").json()
    assert restored["session"]["session_type"] == "strength"

    assert auth_client.delete(f"/api/sessions/delay/{delay_id}").status_code == 404


def test_delay_and_undo_enqueue_outbox_events(auth_client):
    r = auth_client.post("/api/sessions/delay", json={"session_date": THU, "today": THU})
    delay_id = r.json()["delay"]["delay_id"]
    auth_client.delete(f"/api/sessions/delay/{delay_id}")
    types = _outbox_types()
    assert "session_delayed" in types
    assert "session_delay_reverted" in types
