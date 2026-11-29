"""Profile + first-run onboarding."""
from __future__ import annotations

ONBOARD = {
    "display_name": "  Grace  ",
    "units_weight": "lb",
    "units_distance": "mi",
    "timezone": "America/Los_Angeles",
    "goals": ["fat_loss", "upper_body_strength"],
    "constraints": {"days_per_week": 4, "minutes_per_session": 30, "equipment": "dumbbells", "protect": ["knees"]},
}


def test_onboarding_writes_profile_goals_and_merges_constraints(user_client):
    seed_constraints = user_client.get("/api/goals").json()["constraints"]
    assert "rest_days" in seed_constraints

    r = user_client.post("/api/me/onboarding", json=ONBOARD)
    assert r.status_code == 200, r.text
    user = r.json()
    assert user["onboarded"] is True
    assert user["display_name"] == "Grace"
    assert user["units_weight"] == "lb"
    assert user["timezone"] == "America/Los_Angeles"

    goals = user_client.get("/api/goals").json()
    assert goals["goals"] == ["fat_loss", "upper_body_strength"]
    c = goals["constraints"]
    assert c["days_per_week"] == 4 and c["equipment"] == "dumbbells" and c["protect"] == ["knees"]
    # Unknown (seed/Eva) keys survive.
    assert c["rest_days"] == seed_constraints["rest_days"]
    # Routine unchanged: still the seed.
    assert user_client.get("/api/routine/current").json()["source"] == "seed"


def test_onboarding_validation(user_client):
    bad_goals = {**ONBOARD, "goals": []}
    assert user_client.post("/api/me/onboarding", json=bad_goals).status_code == 422
    too_many = {**ONBOARD, "goals": ["a", "b", "c", "d"]}
    assert user_client.post("/api/me/onboarding", json=too_many).status_code == 422
    bad_days = {**ONBOARD, "constraints": {**ONBOARD["constraints"], "days_per_week": 8}}
    assert user_client.post("/api/me/onboarding", json=bad_days).status_code == 422
    bad_tz = {**ONBOARD, "timezone": "Mars/Olympus"}
    assert user_client.post("/api/me/onboarding", json=bad_tz).status_code == 422
    assert user_client.get("/api/auth/me").json()["onboarded"] is False


def test_profile_patch(user_client):
    r = user_client.patch("/api/me/profile", json={"units_weight": "lb", "timezone": "Europe/London"})
    assert r.status_code == 200
    assert r.json()["units_weight"] == "lb"
    assert user_client.get("/api/me/profile").json()["timezone"] == "Europe/London"
    assert user_client.patch("/api/me/profile", json={"units_weight": "stone"}).status_code == 422


def test_today_uses_profile_timezone(user_client, monkeypatch):
    from datetime import date

    import app.routers.sessions as sessions_mod

    seen = {}

    def fake_today(user):
        seen["tz"] = user.timezone
        return date(2026, 7, 2)

    monkeypatch.setattr(sessions_mod, "today_for", fake_today)
    user_client.patch("/api/me/profile", json={"timezone": "Asia/Tokyo"})
    r = user_client.get("/api/sessions/today").json()
    assert r["session_date"] == "2026-07-02"
    assert seen["tz"] == "Asia/Tokyo"


def test_today_for_timezone():
    from types import SimpleNamespace

    from app.services.users import today_for

    # Pacific/Kiritimati (UTC+14) and Pacific/Pago_Pago (UTC-11) are always on different dates.
    ahead = today_for(SimpleNamespace(timezone="Pacific/Kiritimati"))
    behind = today_for(SimpleNamespace(timezone="Pacific/Pago_Pago"))
    assert (ahead - behind).days in (1, 2)  # 25h apart
    assert today_for(SimpleNamespace(timezone="Not/AZone")) is not None
