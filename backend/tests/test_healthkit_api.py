"""HealthKit data in: vitals import merge rules + workout-linked session logs."""
from __future__ import annotations

from sqlalchemy import select

from app.db import SessionLocal
from app.models import OutboxEvent

D = "2026-07-10"


def _imp(c, *entries):
    return c.post("/api/vitals/import", json={"entries": list(entries)})


def _events(kind):
    db = SessionLocal()
    try:
        return [e for e in db.execute(select(OutboxEvent)).scalars() if e.event_type == kind]
    finally:
        db.close()


def test_import_creates_entries_marked_healthkit(auth_client):
    r = _imp(auth_client, {"entry_date": D, "weight_kg": 80.04, "systolic": 120, "diastolic": 80, "sleep_minutes": 430})
    assert r.status_code == 200
    assert r.json()["updated"] == [D]
    e = auth_client.get(f"/api/vitals/{D}").json()
    assert e["weight_kg"] == 80.0
    assert e["source"] == "healthkit"
    assert e["field_sources"]["sleep_minutes"] == "healthkit"


def test_import_brings_the_pulse_measured_with_blood_pressure(auth_client):
    _imp(auth_client, {"entry_date": D, "systolic": 120, "diastolic": 80, "pulse": 72})
    e = auth_client.get(f"/api/vitals/{D}").json()
    assert e["pulse"] == 72
    assert e["field_sources"]["pulse"] == "healthkit"
    assert e["source"] == "healthkit"
    # Out of range is ignored; a typed pulse wins.
    _imp(auth_client, {"entry_date": D, "pulse": 250})
    assert auth_client.get(f"/api/vitals/{D}").json()["pulse"] == 72
    auth_client.put(f"/api/vitals/{D}", json={"pulse": 65})
    _imp(auth_client, {"entry_date": D, "pulse": 80})
    assert auth_client.get(f"/api/vitals/{D}").json()["pulse"] == 65


def test_manual_wins_over_healthkit(auth_client):
    auth_client.put(f"/api/vitals/{D}", json={"weight_kg": 79.0, "sleep_quality": 4})
    r = _imp(auth_client, {"entry_date": D, "weight_kg": 81.0, "sleep_minutes": 400})
    e = auth_client.get(f"/api/vitals/{D}").json()
    assert e["weight_kg"] == 79.0  # typed value untouched
    assert e["sleep_minutes"] == 400  # empty field filled from Health
    assert e["sleep_quality"] == 4
    assert e["source"] == "manual"  # mixed provenance
    assert r.json()["updated"] == [D]


def test_healthkit_value_refreshed_by_later_import(auth_client):
    _imp(auth_client, {"entry_date": D, "weight_kg": 81.0})
    _imp(auth_client, {"entry_date": D, "weight_kg": 80.5})
    assert auth_client.get(f"/api/vitals/{D}").json()["weight_kg"] == 80.5


def test_manual_edit_takes_over_a_healthkit_field(auth_client):
    _imp(auth_client, {"entry_date": D, "weight_kg": 81.0})
    auth_client.put(f"/api/vitals/{D}", json={"weight_kg": 82.0})
    _imp(auth_client, {"entry_date": D, "weight_kg": 70.0})
    e = auth_client.get(f"/api/vitals/{D}").json()
    assert e["weight_kg"] == 82.0
    assert e["source"] == "manual"


def test_legacy_rows_without_field_sources_are_manual(auth_client, owner_id):
    from app.models import HealthEntry

    db = SessionLocal()
    try:
        db.add(HealthEntry(user_id=owner_id, entry_date=D, weight_kg=90.0, field_sources=None))
        db.commit()
    finally:
        db.close()
    _imp(auth_client, {"entry_date": D, "weight_kg": 70.0})
    assert auth_client.get(f"/api/vitals/{D}").json()["weight_kg"] == 90.0


def test_import_only_emits_for_changed_days(auth_client):
    _imp(auth_client, {"entry_date": D, "weight_kg": 81.0}, {"entry_date": "2026-07-11", "weight_kg": 80.0})
    assert len(_events("health_logged")) == 2
    r = _imp(auth_client, {"entry_date": D, "weight_kg": 81.0}, {"entry_date": "2026-07-11", "weight_kg": 79.5})
    assert r.json()["updated"] == ["2026-07-11"]
    assert len(_events("health_logged")) == 3


def test_import_drops_out_of_range_and_empty_days(auth_client):
    r = _imp(
        auth_client,
        {"entry_date": D, "weight_kg": 5000, "systolic": 120},
        {"entry_date": "2026-07-11"},
    )
    assert r.status_code == 200
    assert r.json()["updated"] == [D]
    e = auth_client.get(f"/api/vitals/{D}").json()
    assert e["weight_kg"] is None and e["systolic"] == 120
    assert auth_client.get("/api/vitals/2026-07-11").json() is None


def test_import_rejects_bad_date(auth_client):
    assert _imp(auth_client, {"entry_date": "nope", "weight_kg": 80}).status_code == 400


# ---- Workout-linked logs ----
METRICS = {"avg_hr_bpm": 142, "max_hr_bpm": 171, "active_energy_kcal": 420, "hrv_ms": None}


def test_log_with_health_metrics(auth_client):
    r = auth_client.post(
        "/api/sessions/log",
        json={
            "status": "completed",
            "duration_minutes": 36,
            "session_date": "2026-07-02",
            "source": "healthkit",
            "health_metrics": METRICS,
            "healthkit_workout_id": "HK-UUID-1",
        },
    )
    assert r.status_code == 200
    log = r.json()["log"]
    assert log["source"] == "healthkit"
    assert log["health_metrics"]["avg_hr_bpm"] == 142
    assert log["healthkit_workout_id"] == "HK-UUID-1"
    payload = _events("workout_logged")[-1].payload
    assert payload["source"] == "healthkit"
    assert payload["health_metrics"]["active_energy_kcal"] == 420


def test_resave_without_link_keeps_link(auth_client):
    auth_client.post(
        "/api/sessions/log",
        json={"status": "completed", "duration_minutes": 36, "session_date": "2026-07-02",
              "source": "healthkit", "health_metrics": METRICS, "healthkit_workout_id": "HK-1"},
    )
    log = auth_client.post(
        "/api/sessions/log",
        json={"status": "completed", "duration_minutes": 36, "session_date": "2026-07-02", "notes": "felt good"},
    ).json()["log"]
    assert log["source"] == "healthkit" and log["healthkit_workout_id"] == "HK-1"
    assert log["notes"] == "felt good"


def test_manual_log_defaults(auth_client):
    log = auth_client.post("/api/sessions/log", json={"status": "completed", "duration_minutes": 20}).json()["log"]
    assert log["source"] == "manual"
    assert log["healthkit_workout_id"] is None


def test_patch_sets_healthkit_workout_id(auth_client):
    log = auth_client.post("/api/sessions/log", json={"status": "completed", "duration_minutes": 20}).json()["log"]
    r = auth_client.patch(f"/api/sessions/{log['log_id']}", json={"healthkit_workout_id": "WRITTEN-1"})
    assert r.status_code == 200
    assert r.json()["healthkit_workout_id"] == "WRITTEN-1"
    assert r.json()["source"] == "manual"  # app-written workout doesn't make it a HealthKit log


def test_bad_health_metrics_rejected(auth_client):
    r = auth_client.post(
        "/api/sessions/log",
        json={"status": "completed", "duration_minutes": 20, "health_metrics": {"avg_hr_bpm": "fast"}},
    )
    assert r.status_code == 422
