"""Office-day fallback: day-context endpoint, TodayOut fields, log variant."""
from __future__ import annotations

from sqlalchemy import select

from app.db import SessionLocal
from app.models import OutboxEvent

MON = "2026-07-06"  # Monday → strength "Upper Body & Core" with a "Desk Reset" fallback


def test_day_context_office_swaps_to_fallback(auth_client):
    r = auth_client.post(
        "/api/sessions/day-context", json={"day_context": "office_day", "session_date": MON}
    )
    assert r.status_code == 200
    body = r.json()
    assert body["day_context"] == "office_day"
    assert body["session"]["swap_reason"] == "office_day"
    assert body["session"]["label"] == "Desk Reset"

    day = auth_client.get(f"/api/sessions/today?date={MON}").json()
    assert day["day_context"] == "office_day"
    assert day["session"]["label"] == "Desk Reset"


def test_day_context_toggle_back_to_normal(auth_client):
    auth_client.post("/api/sessions/day-context", json={"day_context": "office_day", "session_date": MON})
    r = auth_client.post(
        "/api/sessions/day-context", json={"day_context": "normal", "session_date": MON}
    )
    assert r.json()["day_context"] == "normal"
    assert r.json()["session"]["session_type"] == "strength"


def test_joint_pain_still_wins_over_office(auth_client):
    auth_client.post("/api/sessions/day-context", json={"day_context": "office_day", "session_date": MON})
    auth_client.post("/api/sessions/readiness", json={"readiness": "joint_pain", "session_date": MON})
    day = auth_client.get(f"/api/sessions/today?date={MON}").json()
    assert day["session"]["swap_reason"] == "joint_pain"


def test_log_fallback_records_variant_and_caps_at_partial(auth_client):
    auth_client.post("/api/sessions/day-context", json={"day_context": "office_day", "session_date": MON})
    r = auth_client.post(
        "/api/sessions/log",
        json={"status": "completed", "duration_minutes": 10, "session_date": MON},
    )
    assert r.status_code == 200
    log = r.json()["log"]
    assert log["variant"] == "fallback"
    assert log["status"] == "partial"  # a completed fallback is capped to partial


def test_log_primary_variant_unchanged(auth_client):
    r = auth_client.post(
        "/api/sessions/log",
        json={"status": "completed", "duration_minutes": 15, "session_date": MON},
    )
    log = r.json()["log"]
    assert log["variant"] == "primary"
    assert log["status"] == "completed"


def test_workout_logged_event_carries_day_context_and_variant(auth_client):
    auth_client.post("/api/sessions/day-context", json={"day_context": "office_day", "session_date": MON})
    auth_client.post(
        "/api/sessions/log",
        json={"status": "completed", "duration_minutes": 10, "session_date": MON},
    )
    db = SessionLocal()
    try:
        events = db.execute(
            select(OutboxEvent).where(OutboxEvent.event_type == "workout_logged")
        ).scalars().all()
    finally:
        db.close()
    payload = events[-1].payload
    assert payload["day_context"] == "office_day"
    assert payload["variant"] == "fallback"


def test_log_joint_pain_variant_swapped(auth_client):
    auth_client.post("/api/sessions/readiness", json={"readiness": "joint_pain", "session_date": MON})
    r = auth_client.post(
        "/api/sessions/log",
        json={"status": "completed", "duration_minutes": 15, "session_date": MON, "swap_reason": "joint_pain"},
    )
    assert r.json()["log"]["variant"] == "swapped"
