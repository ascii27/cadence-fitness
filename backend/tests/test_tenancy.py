"""Tenant isolation: one user can never read or change another user's data."""
from __future__ import annotations

from tests.conftest import make_user_client

THU = "2026-07-02"  # seed routine: Thursday run


def test_logs_are_isolated():
    a = make_user_client()
    b = make_user_client()
    log = a.post(
        "/api/sessions/log",
        json={"status": "completed", "duration_minutes": 30, "session_date": THU, "notes": "A's run"},
    ).json()["log"]

    assert b.get("/api/sessions").json() == []
    day_b = b.get(f"/api/sessions/day/{THU}").json()
    assert day_b["log"] is None
    # B can't edit A's log by id.
    assert b.patch(f"/api/sessions/{log['log_id']}", json={"notes": "hacked"}).status_code == 404
    assert a.get(f"/api/sessions/day/{THU}").json()["log"]["notes"] == "A's run"
    # B logging the same date makes B's own row, leaving A's alone.
    b.post("/api/sessions/log", json={"status": "missed", "duration_minutes": 0, "session_date": THU})
    assert a.get(f"/api/sessions/day/{THU}").json()["log"]["status"] == "completed"
    assert len(a.get("/api/sessions").json()) == 1


def test_streaks_are_isolated():
    a = make_user_client()
    b = make_user_client()
    a.post("/api/sessions/log", json={"status": "completed", "duration_minutes": 30, "session_date": THU})
    assert b.get("/api/adherence").json()["longest_streak"] == 0


def test_vitals_are_isolated():
    a = make_user_client()
    b = make_user_client()
    a.put("/api/vitals/2026-07-10", json={"weight_kg": 80})
    assert b.get("/api/vitals").json() == []
    assert b.get("/api/vitals/2026-07-10").json() is None
    # Same date, separate rows (uniqueness is per user).
    assert b.put("/api/vitals/2026-07-10", json={"weight_kg": 60}).status_code == 200
    assert a.get("/api/vitals/2026-07-10").json()["weight_kg"] == 80


def test_delays_are_isolated():
    a = make_user_client()
    b = make_user_client()
    r = a.post("/api/sessions/delay", json={"session_date": THU, "today": THU})
    assert r.status_code == 200
    delay_id = r.json()["delay"]["delay_id"]
    # B's Thursday is untouched and B can't undo A's delay.
    assert b.get(f"/api/sessions/day/{THU}").json()["delay"] is None
    assert b.delete(f"/api/sessions/delay/{delay_id}").status_code == 404
    assert a.get(f"/api/sessions/day/{THU}").json()["delay"]["delay_id"] == delay_id


def test_goals_are_isolated():
    a = make_user_client()
    b = make_user_client()
    a.patch("/api/goals", json={"goals": ["fat_loss"]})
    assert b.get("/api/goals").json()["goals"] != ["fat_loss"]


def test_routine_is_isolated(client, eva_headers, owner_id):
    other = make_user_client()
    client.put("/api/routine", json={"reason": "owner only", "days": []}, headers=eva_headers)
    assert other.get("/api/routine/current").json()["version"] == 1
    assert len(other.get("/api/routine/history").json()) == 1
    # Revert on the other user has nothing to revert.
    assert other.post("/api/routine/revert").status_code == 409


def test_readiness_and_day_context_isolated():
    a = make_user_client()
    b = make_user_client()
    a.post("/api/sessions/readiness", json={"readiness": "joint_pain", "session_date": THU})
    a.post("/api/sessions/day-context", json={"day_context": "office_day", "session_date": THU})
    day_b = b.get(f"/api/sessions/day/{THU}").json()
    assert day_b["readiness_answered"] is False
    assert day_b["day_context"] == "normal"
