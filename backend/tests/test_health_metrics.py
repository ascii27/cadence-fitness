"""Generic daily Apple Health readings: import, partial updates, reads, privacy."""
from __future__ import annotations

from sqlalchemy import select

from app.db import SessionLocal
from app.models import OutboxEvent

D1, D2 = "2026-07-10", "2026-07-11"


def _import(c, *days):
    r = c.post("/api/health-metrics/import", json={"days": list(days)})
    assert r.status_code == 200, r.text
    return r.json()["updated"]


def test_import_and_read_day(auth_client):
    assert _import(auth_client, {"metric_date": D1, "metrics": {
        "resting_heart_rate_bpm": {"value": 52, "unit": "bpm"},
        "vo2max": {"value": 44.1, "unit": "ml/(kg*min)"},
        "protein_g": {"value": 121.5, "unit": "g"},
    }}) == [D1]
    day = auth_client.get(f"/api/health-metrics/{D1}").json()
    assert day["metrics"]["vo2max"] == {"value": 44.1, "unit": "ml/(kg*min)"}
    assert set(day["metrics"]) == {"resting_heart_rate_bpm", "vo2max", "protein_g"}


def test_null_clears_absent_keeps_same_is_noop(auth_client):
    _import(auth_client, {"metric_date": D1, "metrics": {
        "steps": {"value": 9000, "unit": "count"}, "water_ml": {"value": 1500, "unit": "mL"}}})
    # Same values: no change.
    assert _import(auth_client, {"metric_date": D1, "metrics": {"steps": {"value": 9000, "unit": "count"}}}) == []
    # Null clears steps; water (absent) is left alone.
    assert _import(auth_client, {"metric_date": D1, "metrics": {"steps": None}}) == [D1]
    assert auth_client.get(f"/api/health-metrics/{D1}").json()["metrics"] == {"water_ml": {"value": 1500, "unit": "mL"}}


def test_series_filters_by_key_and_range(auth_client):
    _import(
        auth_client,
        {"metric_date": D1, "metrics": {"weight_kg": {"value": 80.2, "unit": "kg"}, "steps": {"value": 1, "unit": "count"}}},
        {"metric_date": D2, "metrics": {"weight_kg": {"value": 80.0, "unit": "kg"}}},
    )
    rows = auth_client.get(f"/api/health-metrics?start={D1}&end={D2}&metric=weight_kg").json()
    assert [(r["metric_date"], r["value"]) for r in rows] == [(D1, 80.2), (D2, 80.0)]


def test_bad_keys_ignored_and_bad_values_rejected(auth_client):
    assert _import(auth_client, {"metric_date": D1, "metrics": {"Bad Key!": {"value": 1}}}) == []
    r = auth_client.post("/api/health-metrics/import", json={"days": [{"metric_date": D1, "metrics": {"x": {"value": "nan"}}}]})
    assert r.status_code == 422


def test_per_user_and_never_sent_to_eva(auth_client, user_client):
    db = SessionLocal()
    try:
        before = len(db.execute(select(OutboxEvent)).scalars().all())
    finally:
        db.close()
    _import(auth_client, {"metric_date": D1, "metrics": {"steps": {"value": 5, "unit": "count"}}})
    assert user_client.get(f"/api/health-metrics/{D1}").json()["metrics"] == {}
    db = SessionLocal()
    try:
        assert len(db.execute(select(OutboxEvent)).scalars().all()) == before
    finally:
        db.close()
