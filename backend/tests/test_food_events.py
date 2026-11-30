"""ASC-63: food and workout edits reach the Eva changes feed; Eva writes vitals and workouts.

The hermes poller (ASC-77) reads GET /api/eva/changes, so everything Cadence is the
system of record for has to land there as events.
"""
from __future__ import annotations

from datetime import timedelta

import pytest
from sqlalchemy import select

from app.db import SessionLocal
from app.models import OutboxEvent, utcnow
from app.routers import eva
from tests.conftest import make_user_client

FOOD = {"local_date": "2026-11-20", "meal": "lunch", "name": "Rice", "calories": 300,
        "protein_g": 6, "unit_type": "mass", "quantity": 150}


@pytest.fixture(autouse=True)
def no_settle(monkeypatch):
    monkeypatch.setattr(eva, "SETTLE_SECONDS", 0)


def _events(kind: str | None = None) -> list[OutboxEvent]:
    db = SessionLocal()
    try:
        stmt = select(OutboxEvent).order_by(OutboxEvent.seq)
        if kind:
            stmt = stmt.where(OutboxEvent.event_type == kind)
        return list(db.execute(stmt).scalars())
    finally:
        db.close()


def _age_all():
    db = SessionLocal()
    try:
        for ev in db.execute(select(OutboxEvent)).scalars():
            ev.created_at = utcnow() - timedelta(minutes=5)
        db.commit()
    finally:
        db.close()


# ---- Food events ----
def test_food_create_edit_delete_emit_events(auth_client, owner_id):
    e = auth_client.post("/api/food/entries", json=FOOD).json()
    auth_client.patch(f"/api/food/entries/{e['id']}", json={"quantity": 300})
    auth_client.delete(f"/api/food/entries/{e['id']}")
    auth_client.delete(f"/api/food/entries/{e['id']}")  # idempotent: no second event

    kinds = [(ev.event_type, ev.payload["entry_id"]) for ev in _events()]
    assert kinds == [("food_logged", e["id"]), ("food_logged", e["id"]), ("food_deleted", e["id"])]
    created, edited, deleted = _events()
    assert created.payload["calories"] == 300 and created.payload["meal"] == "lunch"
    assert edited.payload["quantity"] == 300 and edited.payload["calories"] == 600  # scaled
    assert deleted.payload["deleted_at"] and deleted.payload["local_date"] == "2026-11-20"
    assert all(ev.payload["user_id"] == owner_id for ev in _events())


def test_retried_create_does_not_duplicate_event(auth_client):
    body = {**FOOD, "id": "11111111-1111-1111-1111-111111111111"}
    auth_client.post("/api/food/entries", json=body)
    auth_client.post("/api/food/entries", json=body)
    assert len(_events("food_logged")) == 1


def test_dismiss_is_an_edit(auth_client):
    e = auth_client.post("/api/food/entries", json=FOOD).json()
    auth_client.patch(f"/api/food/entries/{e['id']}", json={"dismissed": True})
    assert _events("food_logged")[-1].payload["dismissed"] is True


def test_logging_a_saved_meal_emits_one_event_per_item(auth_client):
    meal = auth_client.post("/api/food/meals", json={
        "name": "Lunch box",
        "items": [{"name": "Rice", "calories": 300, "unit_type": "mass", "quantity": 150},
                  {"name": "Salmon", "calories": 250, "unit_type": "mass", "quantity": 100}],
    })
    assert meal.status_code == 201, meal.text
    r = auth_client.post(f"/api/food/meals/{meal.json()['id']}/log", json={"meal": "lunch", "local_date": "2026-11-20"})
    assert r.status_code == 201, r.text
    assert sorted(ev.payload["name"] for ev in _events("food_logged")) == ["Rice", "Salmon"]


def test_non_coached_user_food_stays_in_cadence(user_client):
    user_client.post("/api/food/entries", json=FOOD)
    assert _events() == []


def test_food_events_reach_the_changes_feed(client, auth_client, eva_headers):
    auth_client.post("/api/food/entries", json=FOOD)
    _age_all()
    items = client.get("/api/eva/changes", headers=eva_headers).json()["items"]
    assert [i["kind"] for i in items] == ["food_logged"]
    assert items[0]["data"]["name"] == "Rice"


# ---- Workout edits ----
def test_patching_a_log_emits_workout_logged(auth_client):
    log = auth_client.post(
        "/api/sessions/log", json={"session_date": "2026-11-16", "status": "completed", "duration_minutes": 30}
    ).json()["log"]
    auth_client.patch(f"/api/sessions/{log['log_id']}", json={"rating": 2, "notes": "knee"})
    evs = [ev for ev in _events("workout_logged") if ev.payload["log_id"] == log["log_id"]]
    assert len(evs) == 2
    assert evs[-1].payload["rating"] == 2


# ---- Eva writes ----
def test_eva_logs_vitals_and_workouts(client, auth_client, eva_headers):
    r = client.put("/api/vitals/2026-11-20", json={"weight_kg": 79.5}, headers=eva_headers)
    assert r.status_code == 200
    assert auth_client.get("/api/vitals/2026-11-20").json()["weight_kg"] == 79.5
    assert client.get("/api/vitals/2026-11-20", headers=eva_headers).json()["weight_kg"] == 79.5

    r = client.post(
        "/api/sessions/log",
        json={"session_date": "2026-11-20", "status": "completed", "duration_minutes": 30, "rating": 3},
        headers=eva_headers,
    )
    assert r.status_code == 200, r.text
    log_id = r.json()["log"]["log_id"]
    assert client.patch(f"/api/sessions/{log_id}", json={"notes": "felt fine"}, headers=eva_headers).status_code == 200
    assert auth_client.get("/api/sessions").json()[0]["notes"] == "felt fine"
    assert client.get("/api/sessions", headers=eva_headers).status_code == 200


def test_eva_writes_respect_coaching(client, eva_headers):
    uid = make_user_client().user["user_id"]
    assert client.put(f"/api/vitals/2026-11-20?user_id={uid}", json={"weight_kg": 70}, headers=eva_headers).status_code == 403
    r = client.post(f"/api/sessions/log?user_id={uid}", json={"status": "completed", "duration_minutes": 30},
                    headers=eva_headers)
    assert r.status_code == 403


def test_user_token_ignores_user_id(auth_client):
    other = make_user_client()
    other.put("/api/vitals/2026-11-20?user_id=whatever", json={"weight_kg": 70})
    assert other.get("/api/vitals/2026-11-20").json()["weight_kg"] == 70
    assert auth_client.get("/api/vitals/2026-11-20").json() is None


def test_vitals_import_stays_app_only(client, eva_headers):
    assert client.post("/api/vitals/import", json={"entries": []}, headers=eva_headers).status_code == 401
