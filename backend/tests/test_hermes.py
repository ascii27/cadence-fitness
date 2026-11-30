"""hermes incremental pull (ASC-63): read-only key, per-user feeds, updated_since cursors.

Also covers Eva writing vitals and workouts through the app's own endpoints.
"""
from __future__ import annotations

import time

import pytest

from app.db import SessionLocal
from app.models import User
from app.routers import hermes
from tests.conftest import make_user_client

HERMES = {"Authorization": "Bearer test-hermes-key"}
FEEDS = ("/api/hermes/workouts", "/api/hermes/vitals", "/api/hermes/food")
FOOD = {"local_date": "2026-11-20", "meal": "lunch", "name": "Rice", "calories": 300}


@pytest.fixture(autouse=True)
def no_settle(monkeypatch):
    monkeypatch.setattr(hermes, "SETTLE_SECONDS", 0)


def _coach(user_id: str):
    db = SessionLocal()
    try:
        db.get(User, user_id).eva_coached = True
        db.commit()
    finally:
        db.close()


def _pull(client, path, **params):
    r = client.get(path, params=params, headers=HERMES)
    assert r.status_code == 200, r.text
    return r.json()


# ---- Credentials ----
def test_feeds_need_a_reader_key(client, auth_client, eva_headers):
    for path in FEEDS:
        assert client.get(path).status_code == 401
        assert client.get(path, headers={"Authorization": "Bearer nope"}).status_code == 401
        assert client.get(path, headers=HERMES).status_code == 200
        assert client.get(path, headers=eva_headers).status_code == 200
        # A signed-in app user is not a reader.
        assert auth_client.get(path).status_code == 401


def test_hermes_key_cannot_write_or_read_app_routes(client):
    """The read-only key opens /api/hermes/* and nothing else."""
    assert client.put("/api/vitals/2026-11-20", json={"weight_kg": 80}, headers=HERMES).status_code == 401
    assert client.post("/api/sessions/log", json={"status": "completed", "duration_minutes": 30}, headers=HERMES).status_code == 401
    assert client.post("/api/food/entries", json=FOOD, headers=HERMES).status_code == 401
    assert client.put("/api/routine", json={"days": []}, headers=HERMES).status_code == 401
    assert client.get("/api/eva/changes", headers=HERMES).status_code == 401
    assert client.get("/api/food/entries", headers=HERMES).status_code == 401


def test_feeds_closed_without_keys(client, monkeypatch):
    from app.config import get_settings

    s = get_settings()
    monkeypatch.setattr(s, "hermes_read_key", "")
    monkeypatch.setattr(s, "eva_app_key", "")
    assert client.get("/api/hermes/workouts", headers=HERMES).status_code == 503


def test_feeds_only_serve_coached_users(client):
    other = make_user_client()
    uid = other.user["user_id"]
    assert client.get(f"/api/hermes/vitals?user_id={uid}", headers=HERMES).status_code == 403
    assert client.get("/api/hermes/vitals?user_id=nope", headers=HERMES).status_code == 404
    _coach(uid)
    assert client.get(f"/api/hermes/vitals?user_id={uid}", headers=HERMES).status_code == 200


# ---- Feeds ----
def test_workouts_feed_incremental(client, auth_client):
    a = auth_client.post("/api/sessions/log", json={"session_date": "2026-11-16", "status": "completed", "duration_minutes": 30}).json()["log"]
    auth_client.post("/api/sessions/log", json={"session_date": "2026-11-17", "status": "missed", "duration_minutes": 0})
    full = _pull(client, "/api/hermes/workouts")
    assert [w["session_date"] for w in full["items"]] == ["2026-11-16", "2026-11-17"]
    assert full["more"] is False and full["next"]

    # Nothing new: only the inclusive boundary row repeats.
    again = _pull(client, "/api/hermes/workouts", updated_since=full["next"])
    assert [w["session_date"] for w in again["items"]] == ["2026-11-17"]

    time.sleep(0.01)
    auth_client.patch(f"/api/sessions/{a['log_id']}", json={"rating": 4})
    changed = _pull(client, "/api/hermes/workouts", updated_since=full["next"])
    assert changed["items"][-1]["log_id"] == a["log_id"]
    assert changed["items"][-1]["rating"] == 4


def test_vitals_feed_paging(client, auth_client):
    for day in ("2026-11-18", "2026-11-19", "2026-11-20"):
        auth_client.put(f"/api/vitals/{day}", json={"weight_kg": 80})
    page = _pull(client, "/api/hermes/vitals", limit=2)
    assert [v["entry_date"] for v in page["items"]] == ["2026-11-18", "2026-11-19"]
    assert page["more"] is True
    rest = _pull(client, "/api/hermes/vitals", limit=2, updated_since=page["next"])
    assert [v["entry_date"] for v in rest["items"]] == ["2026-11-19", "2026-11-20"]
    assert rest["more"] is False


def test_food_feed_includes_soft_deletes(client, auth_client):
    e = auth_client.post("/api/food/entries", json=FOOD).json()
    cursor = _pull(client, "/api/hermes/food")["next"]
    time.sleep(0.01)
    auth_client.delete(f"/api/food/entries/{e['id']}")
    items = _pull(client, "/api/hermes/food", updated_since=cursor)["items"]
    assert items[-1]["id"] == e["id"] and items[-1]["deleted_at"] is not None


def test_feeds_are_per_user(client, auth_client):
    other = make_user_client()
    _coach(other.user["user_id"])
    other.put("/api/vitals/2026-11-20", json={"weight_kg": 70})
    auth_client.put("/api/vitals/2026-11-20", json={"weight_kg": 80})
    owner = _pull(client, "/api/hermes/vitals")["items"]
    theirs = _pull(client, "/api/hermes/vitals", user_id=other.user["user_id"])["items"]
    assert [v["weight_kg"] for v in owner] == [80]
    assert [v["weight_kg"] for v in theirs] == [70]


def test_recent_changes_are_held_back(client, auth_client, monkeypatch):
    monkeypatch.setattr(hermes, "SETTLE_SECONDS", 60)
    auth_client.put("/api/vitals/2026-11-20", json={"weight_kg": 80})
    page = _pull(client, "/api/hermes/vitals")
    assert page["items"] == [] and page["next"] is None


# ---- Eva writes (ASC-63 item 2) ----
def test_eva_logs_vitals_and_workouts(client, auth_client, eva_headers):
    r = client.put("/api/vitals/2026-11-20", json={"weight_kg": 79.5}, headers=eva_headers)
    assert r.status_code == 200
    assert auth_client.get("/api/vitals/2026-11-20").json()["weight_kg"] == 79.5

    r = client.post(
        "/api/sessions/log",
        json={"session_date": "2026-11-20", "status": "completed", "duration_minutes": 30, "rating": 3},
        headers=eva_headers,
    )
    assert r.status_code == 200, r.text
    log_id = r.json()["log"]["log_id"]
    r = client.patch(f"/api/sessions/{log_id}", json={"notes": "felt fine"}, headers=eva_headers)
    assert r.status_code == 200
    logs = auth_client.get("/api/sessions").json()
    assert logs[0]["notes"] == "felt fine"


def test_eva_writes_respect_coaching(client, eva_headers):
    other = make_user_client()
    uid = other.user["user_id"]
    r = client.put(f"/api/vitals/2026-11-20?user_id={uid}", json={"weight_kg": 70}, headers=eva_headers)
    assert r.status_code == 403
    r = client.post(f"/api/sessions/log?user_id={uid}", json={"status": "completed", "duration_minutes": 30}, headers=eva_headers)
    assert r.status_code == 403


def test_user_token_ignores_user_id(auth_client):
    other = make_user_client()
    _coach(other.user["user_id"])
    other.put(f"/api/vitals/2026-11-20?user_id=whatever", json={"weight_kg": 70})
    assert other.get("/api/vitals/2026-11-20").json()["weight_kg"] == 70
    assert auth_client.get("/api/vitals/2026-11-20").json() is None


def test_vitals_import_stays_app_only(client, eva_headers):
    r = client.post("/api/vitals/import", json={"entries": []}, headers=eva_headers)
    assert r.status_code == 401
