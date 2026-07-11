"""Vitals feature: HTTP endpoints, upsert, validation, and outbox events."""
from __future__ import annotations

from sqlalchemy import select

from app.db import SessionLocal
from app.models import HealthEntry, OutboxEvent

DAY = "2026-07-11"


def _outbox_types():
    db = SessionLocal()
    try:
        return [e.event_type for e in db.execute(select(OutboxEvent)).scalars().all()]
    finally:
        db.close()


def test_get_absent_day_returns_null(auth_client):
    r = auth_client.get(f"/api/vitals/{DAY}")
    assert r.status_code == 200
    assert r.json() is None


def test_put_creates_and_get_reads_back(auth_client):
    r = auth_client.put(
        f"/api/vitals/{DAY}",
        json={"weight_kg": 80.9, "systolic": 118, "diastolic": 76, "pulse": 58,
              "sleep_minutes": 445, "sleep_quality": 4, "notes": "solid"},
    )
    assert r.status_code == 200
    body = r.json()
    assert body["entry_date"] == DAY
    assert body["weight_kg"] == 80.9
    assert body["sleep_minutes"] == 445

    got = auth_client.get(f"/api/vitals/{DAY}").json()
    assert got["systolic"] == 118
    assert got["sleep_quality"] == 4
    assert got["notes"] == "solid"


def test_put_upserts_same_day(auth_client):
    auth_client.put(f"/api/vitals/{DAY}", json={"weight_kg": 80.0, "systolic": 120, "diastolic": 80})
    auth_client.put(f"/api/vitals/{DAY}", json={"weight_kg": 79.6})  # partial edit
    got = auth_client.get(f"/api/vitals/{DAY}").json()
    assert got["weight_kg"] == 79.6
    assert got["systolic"] == 120  # untouched by the partial save

    db = SessionLocal()
    try:
        assert db.execute(select(HealthEntry)).scalars().all().__len__() == 1
    finally:
        db.close()


def test_list_returns_recent_newest_first(auth_client):
    auth_client.put("/api/vitals/2026-07-09", json={"weight_kg": 81})
    auth_client.put("/api/vitals/2026-07-11", json={"weight_kg": 80})
    rows = auth_client.get("/api/vitals?limit=14").json()
    assert [r["entry_date"] for r in rows] == ["2026-07-11", "2026-07-09"]


def test_out_of_range_rejected(auth_client):
    assert auth_client.put(f"/api/vitals/{DAY}", json={"weight_kg": 5}).status_code == 422
    assert auth_client.put(f"/api/vitals/{DAY}", json={"sleep_quality": 9}).status_code == 422
    assert auth_client.put(f"/api/vitals/{DAY}", json={"systolic": 400}).status_code == 422


def test_invalid_date_rejected(auth_client):
    assert auth_client.put("/api/vitals/not-a-date", json={"weight_kg": 80}).status_code == 400
    assert auth_client.get("/api/vitals/2026-13-99").status_code == 400


def test_save_enqueues_health_logged_event(auth_client):
    auth_client.put(f"/api/vitals/{DAY}", json={"weight_kg": 80.9, "sleep_minutes": 445})
    assert "health_logged" in _outbox_types()


def test_requires_auth(client):
    assert client.get(f"/api/vitals/{DAY}").status_code == 401
    assert client.put(f"/api/vitals/{DAY}", json={"weight_kg": 80}).status_code == 401
