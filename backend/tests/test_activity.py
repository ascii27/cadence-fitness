"""ASC-73 — Apple Health activity: import, credit toward streaks/adherence, privacy."""
from __future__ import annotations

from datetime import date

from sqlalchemy import select

from app.db import SessionLocal
from app.models import ActivityDay, OutboxEvent
from app.services import streaks

PLANNED = {"monday", "wednesday", "thursday", "friday", "saturday"}  # seed routine
THU, FRI, SAT, SUN = "2026-07-09", "2026-07-10", "2026-07-11", "2026-07-12"


def _workout(minutes=32, uuid="W1"):
    return {
        "uuid": uuid,
        "activity_type": 37,
        "name": "Running",
        "start": "2026-07-10T07:00:00",
        "duration_minutes": minutes,
        "source_name": "Strava",
        "energy_kcal": 310,
    }


def _import(c, *days):
    r = c.post("/api/activity/import", json={"days": list(days)})
    assert r.status_code == 200, r.text
    return r.json()


def _today(c, d):
    r = c.get(f"/api/sessions/today?date={d}")
    assert r.status_code == 200, r.text
    return r.json()


def _log(c, d, status="completed"):
    r = c.post(
        "/api/sessions/log",
        json={"status": status, "session_date": d, "session_type": "run", "duration_minutes": 30},
    )
    assert r.status_code == 200, r.text


# ---- pure merge ----

def test_credit_fills_unlogged_days_only():
    merged = streaks.with_activity_credit({FRI: "missed", THU: None}, {FRI, THU, SAT})
    assert merged == {FRI: "missed", THU: "partial", SAT: "partial"}


def test_credit_on_rest_day_changes_nothing():
    # Sat completed; Sun (rest) has activity; streak walks from Sun.
    merged = streaks.with_activity_credit({SAT: "completed"}, {SUN})
    assert streaks.compute_current_streak(PLANNED, merged, date(2026, 7, 12)) == 1


def test_credited_day_keeps_streak_alive():
    statuses = streaks.with_activity_credit({THU: "completed", SAT: "completed"}, {FRI})
    assert streaks.compute_current_streak(PLANNED, statuses, date(2026, 7, 11)) == 3


# ---- import ----

def test_import_creates_replaces_and_reports_changes(auth_client):
    res = _import(auth_client, {"activity_date": FRI, "steps": 4200, "workouts": [_workout()]})
    assert res["updated"] == [FRI]
    # Same values again: nothing changed.
    assert _import(auth_client, {"activity_date": FRI, "steps": 4200, "workouts": [_workout()]})["updated"] == []
    # New totals replace the old ones, workouts included.
    assert _import(auth_client, {"activity_date": FRI, "steps": 9100, "workouts": []})["updated"] == [FRI]
    day = auth_client.get(f"/api/activity/{FRI}").json()
    assert day["steps"] == 9100
    assert day["workouts"] == []


def test_import_skips_empty_days(auth_client):
    assert _import(auth_client, {"activity_date": FRI})["updated"] == []
    assert auth_client.get(f"/api/activity/{FRI}").json() is None


def test_import_rejects_out_of_range(auth_client):
    r = auth_client.post("/api/activity/import", json={"days": [{"activity_date": FRI, "steps": -5}]})
    assert r.status_code == 422


def test_list_range(auth_client):
    _import(
        auth_client,
        {"activity_date": THU, "steps": 12000},
        {"activity_date": FRI, "steps": 300},
        {"activity_date": SAT, "workouts": [_workout(5)]},
    )
    rows = auth_client.get(f"/api/activity?start={THU}&end={SAT}").json()
    assert [(r["activity_date"], r["credit"]) for r in rows] == [(THU, "steps"), (FRI, None), (SAT, None)]


# ---- credit through the API ----

def test_workout_credits_unlogged_planned_day(auth_client):
    _log(auth_client, THU)
    _import(auth_client, {"activity_date": FRI, "workouts": [_workout()]})
    day = _today(auth_client, FRI)
    assert day["activity_credit"] == "workout"
    assert day["activity"]["workouts"][0]["source_name"] == "Strava"
    assert day["streak"] == 2


def test_short_workout_does_not_credit(auth_client):
    _import(auth_client, {"activity_date": FRI, "workouts": [_workout(9)]})
    assert _today(auth_client, FRI)["activity_credit"] is None


def test_step_goal_credits_and_is_configurable(auth_client):
    _import(auth_client, {"activity_date": FRI, "steps": 8000})
    assert _today(auth_client, FRI)["activity_credit"] is None  # default goal 10k
    r = auth_client.patch("/api/me/profile", json={"step_goal": 7500})
    assert r.status_code == 200 and r.json()["step_goal"] == 7500
    assert _today(auth_client, FRI)["activity_credit"] == "steps"
    auth_client.patch("/api/me/profile", json={"step_goal": 0})  # off
    assert _today(auth_client, FRI)["activity_credit"] is None


def test_typed_log_wins_over_activity(auth_client):
    _import(auth_client, {"activity_date": FRI, "workouts": [_workout()]})
    _log(auth_client, FRI, status="missed")
    day = _today(auth_client, FRI)
    assert day["activity_credit"] is None
    assert day["streak"] == 0


def test_rest_day_activity_is_shown_but_not_credited(auth_client):
    _import(auth_client, {"activity_date": SUN, "steps": 15000})
    day = _today(auth_client, SUN)
    assert day["session"]["is_rest"] is True
    assert day["activity"]["credit"] == "steps"
    assert day["activity_credit"] is None


def test_readiness_response_keeps_activity(auth_client):
    _import(auth_client, {"activity_date": FRI, "steps": 500})
    r = auth_client.post("/api/sessions/readiness", json={"readiness": "great", "session_date": FRI})
    assert r.json()["activity"]["steps"] == 500


def test_adherence_counts_credited_days(auth_client):
    # Current week only: adherence weekly summary runs to the real today, so
    # check the credited day appears in the longest streak instead.
    _log(auth_client, THU)
    _import(auth_client, {"activity_date": FRI, "workouts": [_workout()]})
    _log(auth_client, SAT)
    assert auth_client.get("/api/adherence").json()["longest_streak"] == 3


# ---- privacy / tenancy ----

def test_activity_never_reaches_outbox(auth_client):
    db = SessionLocal()
    try:
        before = db.execute(select(OutboxEvent)).scalars().all().__len__()
    finally:
        db.close()
    _import(auth_client, {"activity_date": FRI, "steps": 12000, "workouts": [_workout()]})
    db = SessionLocal()
    try:
        assert db.execute(select(OutboxEvent)).scalars().all().__len__() == before
    finally:
        db.close()


def test_eva_state_stays_logs_only(auth_client, eva_headers, client):
    _import(auth_client, {"activity_date": FRI, "workouts": [_workout()]})
    r = client.get("/api/state", headers=eva_headers)
    assert r.status_code == 200
    assert r.json()["last_log_date"] is None


def test_activity_is_per_user(auth_client, user_client):
    _import(auth_client, {"activity_date": FRI, "steps": 12000})
    assert user_client.get(f"/api/activity/{FRI}").json() is None
    _import(user_client, {"activity_date": FRI, "steps": 50})
    assert auth_client.get(f"/api/activity/{FRI}").json()["steps"] == 12000
    db = SessionLocal()
    try:
        assert len(db.execute(select(ActivityDay)).scalars().all()) == 2
    finally:
        db.close()
