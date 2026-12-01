"""Food log (ASC-62): entries, totals, dates, feed, goals, workout adjustment,
tenant isolation, Eva scoping, saved meals + photos, search."""
from __future__ import annotations

from pathlib import Path

import pytest

from app.config import get_settings
from app.db import SessionLocal
from app.models import CustomFood, Food, SessionLog, User
from app.services import food as food_svc
from tests.conftest import make_user_client

DAY = "2026-11-28"


def entry(**kw):
    body = {"meal": "breakfast", "name": "Oatmeal", "calories": 300, "protein_g": 10, "carbs_g": 50, "fat_g": 6,
            "local_date": DAY, "unit_type": "mass", "quantity": 80}
    body.update(kw)
    return body


@pytest.fixture
def owner():
    return make_user_client(fresh=False)


def _set_user(user_id: str, **fields):
    db = SessionLocal()
    try:
        u = db.get(User, user_id)
        for k, v in fields.items():
            setattr(u, k, v)
        db.commit()
    finally:
        db.close()


# ---- Entries and totals ----
def test_create_and_day_totals(user_client):
    assert user_client.post("/api/food/entries", json=entry()).status_code == 201
    user_client.post("/api/food/entries", json=entry(meal="lunch", name="Ramen", calories=550, protein_g=20,
                                                       carbs_g=70, fat_g=18, sodium_mg=2000))
    user_client.post("/api/food/entries", json=entry(meal="lunch", name="Tea", calories=0, protein_g=None,
                                                       carbs_g=None, fat_g=None, unit_type="volume", quantity=300))
    day = user_client.get(f"/api/food/day?date={DAY}").json()
    assert len(day["entries"]) == 3
    assert day["totals"]["calories"] == 850
    assert day["totals"]["protein_g"] == 30
    assert day["meals"]["lunch"]["calories"] == 550
    assert day["meals"]["dinner"]["calories"] == 0
    assert day["meals"]["lunch"]["sodium_mg"] == 2000
    assert day["goal"] is None and day["target_calories"] is None


def test_quick_add_calories_only(user_client):
    r = user_client.post("/api/food/entries", json={"meal": "snack", "name": "Quick add", "calories": 150,
                                                      "source": "quick_add", "local_date": DAY})
    assert r.status_code == 201
    assert r.json()["protein_g"] is None
    assert user_client.get(f"/api/food/day?date={DAY}").json()["totals"]["calories"] == 150


def test_validation(user_client):
    assert user_client.post("/api/food/entries", json=entry(meal="brunch")).status_code == 422
    assert user_client.post("/api/food/entries", json=entry(calories=-5)).status_code == 422
    assert user_client.post("/api/food/entries", json=entry(source="notion")).status_code == 422
    assert user_client.get("/api/food/day?date=2026-13-01").status_code == 400


def test_client_id_makes_create_idempotent(user_client):
    body = entry(id="cl_abc12345")
    first = user_client.post("/api/food/entries", json=body)
    again = user_client.post("/api/food/entries", json=body)
    assert first.status_code == 201 and again.status_code == 200
    assert first.json()["id"] == again.json()["id"] == "cl_abc12345"
    assert len(user_client.get(f"/api/food/day?date={DAY}").json()["entries"]) == 1
    # Another user can't claim (or learn about) that id.
    other = make_user_client()
    assert other.post("/api/food/entries", json=body).status_code == 409


def test_patch_quantity_scales_nutrients(user_client):
    e = user_client.post("/api/food/entries", json=entry()).json()
    r = user_client.patch(f"/api/food/entries/{e['id']}", json={"quantity": 160})
    assert r.status_code == 200
    assert r.json()["calories"] == 600 and r.json()["protein_g"] == 20
    # Explicit nutrients win over scaling.
    r = user_client.patch(f"/api/food/entries/{e['id']}", json={"quantity": 40, "calories": 155})
    assert r.json()["calories"] == 155 and r.json()["protein_g"] == 20
    r = user_client.patch(f"/api/food/entries/{e['id']}", json={"meal": "dinner", "local_date": "2026-11-27"})
    assert r.json()["meal"] == "dinner"
    assert user_client.get("/api/food/day?date=2026-11-27").json()["meals"]["dinner"]["calories"] == 155


def test_local_date_follows_user_timezone(user_client):
    _set_user(user_client.user["user_id"], timezone="Asia/Tokyo")
    # 20:00 UTC on the 28th is 05:00 on the 29th in Tokyo.
    r = user_client.post("/api/food/entries", json={"meal": "breakfast", "name": "Toast", "calories": 120,
                                                      "logged_at": "2026-11-28T20:00:00Z"})
    assert r.json()["local_date"] == "2026-11-29"
    _set_user(user_client.user["user_id"], timezone="America/Los_Angeles")
    r = user_client.post("/api/food/entries", json={"meal": "breakfast", "name": "Toast", "calories": 120,
                                                      "logged_at": "2026-11-28T20:00:00Z"})
    assert r.json()["local_date"] == "2026-11-28"


def test_soft_delete_and_updated_since_feed(user_client):
    a = user_client.post("/api/food/entries", json=entry(name="A")).json()
    b = user_client.post("/api/food/entries", json=entry(name="B")).json()
    feed = user_client.get("/api/food/entries").json()
    assert {e["name"] for e in feed["entries"]} == {"A", "B"}
    cursor = feed["next"]

    assert user_client.delete(f"/api/food/entries/{a['id']}").status_code == 200
    assert user_client.delete(f"/api/food/entries/{a['id']}").status_code == 200  # idempotent
    day = user_client.get(f"/api/food/day?date={DAY}").json()
    assert [e["name"] for e in day["entries"]] == ["B"]

    changed = user_client.get("/api/food/entries", params={"updated_since": cursor}).json()["entries"]
    deleted = [e for e in changed if e["id"] == a["id"]]
    assert deleted and deleted[0]["deleted_at"] is not None
    assert user_client.patch(f"/api/food/entries/{a['id']}", json={"calories": 1}).status_code == 404
    assert b["id"] in {e["id"] for e in user_client.get("/api/food/entries").json()["entries"]}


def test_dismiss_flag(user_client):
    e = user_client.post("/api/food/entries", json=entry()).json()
    r = user_client.patch(f"/api/food/entries/{e['id']}", json={"dismissed": True})
    assert r.json()["dismissed_at"] is not None
    r = user_client.patch(f"/api/food/entries/{e['id']}", json={"dismissed": False})
    assert r.json()["dismissed_at"] is None


# ---- Goals and workout adjustment ----
def test_goal_selection_by_date(user_client):
    user_client.put("/api/food/goals", json={"effective_from": "2026-11-01", "calories": 2200,
                                              "protein_pct": 30, "fat_pct": 30, "carbs_pct": 40})
    user_client.put("/api/food/goals", json={"effective_from": "2026-11-20", "calories": 1900,
                                              "protein_pct": 36, "fat_pct": 28, "carbs_pct": 36})
    assert user_client.get("/api/food/day?date=2026-10-31").json()["goal"] is None
    assert user_client.get("/api/food/day?date=2026-11-10").json()["goal"]["calories"] == 2200
    assert user_client.get("/api/food/day?date=2026-11-20").json()["goal"] == {
        "effective_from": "2026-11-20", "calories": 1900, "protein_pct": 36, "fat_pct": 28, "carbs_pct": 36}
    # Same effective date replaces, not duplicates.
    user_client.put("/api/food/goals", json={"effective_from": "2026-11-20", "calories": 1800})
    goals = user_client.get("/api/food/goals").json()
    assert [g["effective_from"] for g in goals["history"]] == ["2026-11-20", "2026-11-01"]
    assert goals["current"]["calories"] == 1800
    user_client.post("/api/food/entries", json=entry(local_date="2026-11-25", calories=500))
    day = user_client.get("/api/food/day?date=2026-11-25").json()
    assert day["target_calories"] == 1800 and day["remaining_calories"] == 1300
    assert user_client.put("/api/food/goals", json={"calories": 100}).status_code == 422


def test_goal_split_must_be_whole_and_add_up(user_client):
    ok = {"calories": 2200, "protein_pct": 36, "fat_pct": 28, "carbs_pct": 36}
    r = user_client.put("/api/food/goals", json=ok)
    assert r.status_code == 200
    # Exactly the shape the Eva board reads (ASC-90): no gram goals anywhere.
    assert set(r.json()["current"]) == {"effective_from", "calories", "protein_pct", "fat_pct", "carbs_pct"}
    for bad in (
        {**ok, "carbs_pct": 35},           # adds up to 99
        {**ok, "carbs_pct": None},         # partial split
        {"calories": 2000, "protein_pct": 100.5, "fat_pct": 0, "carbs_pct": 0},
        {**ok, "protein_pct": -1, "carbs_pct": 73},
    ):
        assert user_client.put("/api/food/goals", json=bad).status_code == 422, bad
    # Calories alone is fine (no macro goal), and gram fields are ignored.
    r = user_client.put("/api/food/goals", json={"calories": 1800, "protein_g": 150})
    assert r.json()["current"]["calories"] == 1800 and r.json()["current"]["protein_pct"] is None


def test_board_reads_goals_with_eva_key(client, owner_id, eva_headers):
    owner = make_user_client(fresh=False)
    owner.put("/api/food/goals", json={"calories": 2200, "protein_pct": 36, "fat_pct": 28, "carbs_pct": 36})
    r = client.get(f"/api/food/goals?user_id={owner_id}", headers=eva_headers)
    assert r.status_code == 200
    cur = r.json()["current"]
    assert (cur["calories"], cur["protein_pct"], cur["fat_pct"], cur["carbs_pct"]) == (2200, 36, 28, 36)


def _log_workout(user_id: str, day: str, kcal: int):
    db = SessionLocal()
    try:
        db.add(SessionLog(user_id=user_id, session_date=day, day_of_week="friday", session_type="run",
                          status="completed", health_metrics={"active_energy_kcal": kcal}))
        db.commit()
    finally:
        db.close()


def test_workout_calories_adjust_target(user_client):
    uid = user_client.user["user_id"]
    user_client.put("/api/food/goals", json={"effective_from": "2026-11-01", "calories": 1800})
    _log_workout(uid, DAY, 320)
    _log_workout(uid, DAY, 80)
    other = make_user_client()
    _log_workout(other.user["user_id"], DAY, 999)  # never counts for someone else

    day = user_client.get(f"/api/food/day?date={DAY}").json()
    assert day["workout_kcal"] == 400 and day["workout_adjustment_kcal"] == 0 and day["target_calories"] == 1800

    r = user_client.patch("/api/me/profile", json={"workout_calories_adjust_target": True})
    assert r.json()["workout_calories_adjust_target"] is True
    day = user_client.get(f"/api/food/day?date={DAY}").json()
    assert day["workout_adjustment_kcal"] == 400 and day["target_calories"] == 2200


def test_profile_food_settings(user_client):
    r = user_client.patch("/api/me/profile", json={"units_food": "imperial", "height_cm": 175, "sex": "male",
                                                    "birth_date": "1985-04-02", "goal_weight_kg": 68})
    assert r.status_code == 200
    u = r.json()
    assert u["units_food"] == "imperial" and u["height_cm"] == 175 and u["goal_weight_kg"] == 68
    assert user_client.patch("/api/me/profile", json={"units_food": "us"}).status_code == 422
    assert user_client.patch("/api/me/profile", json={"height_cm": None}).json()["height_cm"] is None


# ---- Tenant isolation ----
def test_tenant_isolation_everywhere(user_client):
    other = make_user_client()
    e = user_client.post("/api/food/entries", json=entry()).json()
    f = user_client.post("/api/food/custom", json={"name": "My bar", "calories": 210}).json()
    m = user_client.post("/api/food/meals", json={"name": "Usual breakfast", "items": [
        {"name": "Natto", "calories": 90}]}).json()
    user_client.put("/api/food/goals", json={"calories": 1800})

    # Reads by the other user see nothing.
    assert other.get(f"/api/food/day?date={DAY}").json()["entries"] == []
    assert other.get("/api/food/entries").json()["entries"] == []
    assert other.get("/api/food/custom").json() == []
    assert other.get("/api/food/meals").json() == []
    assert other.get("/api/food/goals").json()["current"] is None
    assert other.get("/api/food/recent").json() == {"recent": [], "frequent": []}
    assert other.get("/api/food/search?q=oat").json() == []
    assert other.get("/api/food/search?q=bar").json() == []
    # Writes by the other user are 404s and change nothing.
    assert other.patch(f"/api/food/entries/{e['id']}", json={"calories": 1}).status_code == 404
    assert other.delete(f"/api/food/entries/{e['id']}").status_code == 404
    assert other.patch(f"/api/food/custom/{f['id']}", json={"name": "x"}).status_code == 404
    assert other.delete(f"/api/food/custom/{f['id']}").status_code == 404
    assert other.get(f"/api/food/meals/{m['id']}").status_code == 404
    assert other.delete(f"/api/food/meals/{m['id']}").status_code == 404
    assert other.post(f"/api/food/meals/{m['id']}/log", json={"meal": "lunch"}).status_code == 404
    assert other.post(f"/api/food/meals/{m['id']}/photo",
                      files={"photo": ("p.jpg", b"\xff\xd8xx", "image/jpeg")}).status_code == 404
    # A user token ignores ?user_id=: you only ever act on your own data.
    uid = user_client.user["user_id"]
    assert other.get(f"/api/food/day?date={DAY}&user_id={uid}").json()["entries"] == []
    # Owner's data intact.
    assert user_client.get(f"/api/food/day?date={DAY}").json()["totals"]["calories"] == 300
    assert len(user_client.get("/api/food/custom").json()) == 1


def test_requires_auth(client):
    for path in ("/api/food/day", "/api/food/entries", "/api/food/recent", "/api/food/goals", "/api/food/meals"):
        assert client.get(path).status_code == 401


# ---- Eva ----
def test_eva_defaults_to_owner(client, owner, eva_headers):
    r = client.post("/api/food/entries", headers=eva_headers,
                    json=entry(name="Onigiri", source="eva_voice", calories=180))
    assert r.status_code == 201
    assert owner.get(f"/api/food/day?date={DAY}").json()["totals"]["calories"] == 180
    feed = client.get("/api/food/entries", headers=eva_headers).json()["entries"]
    assert [e["source"] for e in feed] == ["eva_voice"]


def test_eva_forbidden_for_non_coached(client, user_client, eva_headers):
    uid = user_client.user["user_id"]
    assert client.get(f"/api/food/day?user_id={uid}", headers=eva_headers).status_code == 403
    assert client.post(f"/api/food/entries?user_id={uid}", headers=eva_headers, json=entry()).status_code == 403
    assert client.get(f"/api/food/entries?user_id={uid}", headers=eva_headers).status_code == 403
    _set_user(uid, eva_coached=True)
    assert client.post(f"/api/food/entries?user_id={uid}", headers=eva_headers, json=entry()).status_code == 201
    assert user_client.get(f"/api/food/day?date={DAY}").json()["totals"]["calories"] == 300


def test_eva_wrong_key(client):
    assert client.get("/api/food/day", headers={"Authorization": "Bearer nope"}).status_code == 401


# ---- Custom foods ----
def test_custom_food_crud_keeps_past_entries(user_client):
    f = user_client.post("/api/food/custom", json={"name": "Protein bar", "brand": "Acme", "calories": 210,
                                                    "protein_g": 20, "serving_description": "1 bar (45 g)"}).json()
    user_client.post("/api/food/entries", json=entry(name="Protein bar", calories=210, food_ref=f"custom:{f['id']}"))
    r = user_client.patch(f"/api/food/custom/{f['id']}", json={"calories": 230})
    assert r.json()["calories"] == 230
    assert user_client.delete(f"/api/food/custom/{f['id']}").status_code == 200
    assert user_client.get("/api/food/custom").json() == []
    assert user_client.get(f"/api/food/day?date={DAY}").json()["totals"]["calories"] == 210


# ---- Saved meals and photos ----
def _photo_root() -> Path:
    return Path(get_settings().food_photo_dir)


def test_saved_meal_log_copies_entries(user_client):
    m = user_client.post("/api/food/meals", json={"name": "Teishoku", "items": [
        {"name": "Rice", "unit_type": "mass", "quantity": 150, "calories": 250, "carbs_g": 55},
        {"name": "Miso soup", "unit_type": "volume", "quantity": 200, "calories": 60},
    ]}).json()
    assert m["totals"]["calories"] == 310 and not m["has_photo"]
    r = user_client.post(f"/api/food/meals/{m['id']}/log", json={"meal": "dinner", "local_date": "2026-11-20"})
    assert r.status_code == 201 and len(r.json()) == 2
    day = user_client.get("/api/food/day?date=2026-11-20").json()
    assert day["meals"]["dinner"]["calories"] == 310
    # Deleting the meal never touches logged entries.
    user_client.delete(f"/api/food/meals/{m['id']}")
    assert user_client.get("/api/food/day?date=2026-11-20").json()["totals"]["calories"] == 310


def test_saved_meal_photo_lifecycle(user_client):
    m = user_client.post("/api/food/meals", json={"name": "Bento", "items": [{"name": "Bento", "calories": 700}]}).json()
    jpeg = b"\xff\xd8\xff\xe0fake-jpeg-bytes"
    # The part type is generic (as some iOS uploads send it); the server reads the bytes.
    r = user_client.post(f"/api/food/meals/{m['id']}/photo", files={"photo": ("m.jpg", jpeg, "application/octet-stream")})
    assert r.status_code == 200 and r.json()["has_photo"]
    path = _photo_root() / user_client.user["user_id"] / f"{m['id']}.jpg"
    assert path.read_bytes() == jpeg

    got = user_client.get(f"/api/food/meals/{m['id']}/photo")
    assert got.status_code == 200 and got.content == jpeg
    other = make_user_client()
    assert other.get(f"/api/food/meals/{m['id']}/photo").status_code == 404
    from fastapi.testclient import TestClient
    from app.main import app
    assert TestClient(app).get(f"/api/food/meals/{m['id']}/photo").status_code == 401

    assert user_client.post(f"/api/food/meals/{m['id']}/photo",
                            files={"photo": ("m.gif", b"GIF89a", "image/gif")}).status_code == 415
    assert user_client.delete(f"/api/food/meals/{m['id']}").status_code == 200
    assert not path.exists()
    assert user_client.get(f"/api/food/meals/{m['id']}").status_code == 404


def test_saved_meal_edit_keeps_logged_entries(user_client):
    m = user_client.post("/api/food/meals", json={"name": "Teishoku", "items": [
        {"name": "Rice", "unit_type": "mass", "quantity": 150, "calories": 250},
        {"name": "Miso soup", "unit_type": "volume", "quantity": 200, "calories": 60},
    ]}).json()
    user_client.post(f"/api/food/meals/{m['id']}/log", json={"meal": "dinner", "local_date": "2026-11-20"})

    r = user_client.patch(f"/api/food/meals/{m['id']}", json={"name": "  Big teishoku ", "items": [
        {"name": "Rice", "unit_type": "mass", "quantity": 300, "calories": 500},
        {"name": "Salmon", "unit_type": "mass", "quantity": 80, "calories": 160, "protein_g": 18},
    ]})
    assert r.status_code == 200
    got = r.json()
    assert got["name"] == "Big teishoku"
    assert [i["name"] for i in got["items"]] == ["Rice", "Salmon"]
    assert got["totals"]["calories"] == 660 and got["totals"]["protein_g"] == 18
    assert got["updated_at"] >= m["updated_at"]
    # Rename only: items untouched.
    assert user_client.patch(f"/api/food/meals/{m['id']}", json={"name": "Dinner"}).json()["totals"]["calories"] == 660
    # An empty item list is rejected (delete the meal instead).
    assert user_client.patch(f"/api/food/meals/{m['id']}", json={"items": []}).status_code == 422
    # The earlier log is a copy.
    assert user_client.get("/api/food/day?date=2026-11-20").json()["totals"]["calories"] == 310
    assert make_user_client().patch(f"/api/food/meals/{m['id']}", json={"name": "x"}).status_code == 404


def test_saved_meal_photo_replace_and_remove(user_client):
    m = user_client.post("/api/food/meals", json={"name": "Bento", "items": [{"name": "Bento", "calories": 700}]}).json()
    folder = _photo_root() / user_client.user["user_id"]
    png = b"\x89PNG\r\n\x1a\nfake-png"
    user_client.post(f"/api/food/meals/{m['id']}/photo", files={"photo": ("m.png", png, "image/png")})
    assert (folder / f"{m['id']}.png").exists()
    # Replacing with another type removes the old file.
    jpeg = b"\xff\xd8\xff\xe0fake-jpeg-bytes"
    user_client.post(f"/api/food/meals/{m['id']}/photo", files={"photo": ("m.jpg", jpeg, "image/jpeg")})
    assert not (folder / f"{m['id']}.png").exists()
    assert (folder / f"{m['id']}.jpg").read_bytes() == jpeg

    assert make_user_client().delete(f"/api/food/meals/{m['id']}/photo").status_code == 404
    assert (folder / f"{m['id']}.jpg").exists()
    r = user_client.delete(f"/api/food/meals/{m['id']}/photo")
    assert r.status_code == 200 and not r.json()["has_photo"]
    assert not (folder / f"{m['id']}.jpg").exists()
    assert user_client.get(f"/api/food/meals/{m['id']}/photo").status_code == 404
    assert user_client.get(f"/api/food/meals/{m['id']}").status_code == 200  # the meal stays
    assert user_client.delete(f"/api/food/meals/{m['id']}/photo").status_code == 200  # idempotent


def test_saved_meals_and_custom_foods_search(user_client):
    user_client.post("/api/food/meals", json={"name": "Usual breakfast", "items": [{"name": "Natto", "calories": 90}]})
    user_client.post("/api/food/meals", json={"name": "Curry night", "items": [{"name": "Katsu curry", "calories": 900}]})
    names = lambda r: sorted(m["name"] for m in r.json())  # noqa: E731
    assert names(user_client.get("/api/food/meals?q=natto")) == ["Usual breakfast"]
    assert names(user_client.get("/api/food/meals?q=CURRY night")) == ["Curry night"]
    assert names(user_client.get("/api/food/meals?q=")) == ["Curry night", "Usual breakfast"]
    assert user_client.get("/api/food/meals?q=pizza").json() == []

    f = user_client.post("/api/food/custom", json={"name": "Protein bar", "brand": "Acme", "calories": 210}).json()
    user_client.post("/api/food/custom", json={"name": "Granola", "calories": 400})
    assert [x["name"] for x in user_client.get("/api/food/custom?q=acme").json()] == ["Protein bar"]
    assert user_client.get(f"/api/food/custom/{f['id']}").json()["brand"] == "Acme"
    assert make_user_client().get(f"/api/food/custom/{f['id']}").status_code == 404
    user_client.delete(f"/api/food/custom/{f['id']}")
    assert user_client.get(f"/api/food/custom/{f['id']}").status_code == 404


def test_saved_meal_client_id_idempotent(user_client):
    body = {"id": "meal_abc12345", "name": "Usual", "items": [{"name": "Natto", "calories": 90}]}
    assert user_client.post("/api/food/meals", json=body).json()["id"] == "meal_abc12345"
    user_client.post("/api/food/meals", json=body)
    assert len(user_client.get("/api/food/meals").json()) == 1


# ---- Search and recents ----
def _add_foods(*foods: dict):
    db = SessionLocal()
    try:
        for f in foods:
            db.add(Food(**f))
        db.flush()
        food_svc.refresh_fts(db)
        db.commit()
    finally:
        db.close()


def test_search_ranks_history_then_custom_then_catalog(user_client):
    _add_foods(
        {"source": "usda", "source_id": "1", "name": "Banana, raw", "calories": 89, "serving_quantity": 118,
         "serving_description": "1 medium"},
        {"source": "off", "source_id": "2", "name": "Banana chips", "brand": "Snacko", "calories": 520},
        {"source": "usda", "source_id": "3", "name": "Apple, raw", "calories": 52},
    )
    user_client.post("/api/food/custom", json={"name": "Banana smoothie", "calories": 180})
    for _ in range(2):
        user_client.post("/api/food/entries", json=entry(name="Banana bread", calories=320, quantity=None,
                                                           unit_type="count"))
    results = user_client.get("/api/food/search?q=banan").json()
    assert [r["kind"] for r in results[:3]] == ["recent", "custom", "catalog"]
    assert results[0]["name"] == "Banana bread" and results[0]["times_logged"] == 2
    catalog = [r for r in results if r["kind"] == "catalog"]
    assert [r["name"] for r in catalog] == ["Banana, raw", "Banana chips"]  # generic before branded
    assert catalog[0]["basis_quantity"] == 100 and catalog[0]["serving_quantity"] == 118
    assert all(r["name"] != "Apple, raw" for r in results)


def test_search_logged_catalog_food_not_repeated(user_client):
    _add_foods({"source": "usda", "source_id": "9", "name": "Greek yogurt", "calories": 59})
    fid = user_client.get("/api/food/search?q=yogurt").json()[0]["ref"]
    user_client.post("/api/food/entries", json=entry(name="Greek yogurt", calories=100, quantity=170,
                                                       food_ref=fid))
    results = user_client.get("/api/food/search?q=yogurt").json()
    assert [r["kind"] for r in results] == ["recent"]


def test_search_japanese_substring(user_client):
    _add_foods(
        {"source": "mext", "source_id": "01088", "name": "こめ 精白米 うるち米 (white rice)", "country": "jp", "calories": 342},
        {"source": "off", "source_id": "4901", "name": "とんこつラーメン", "brand": "日清", "country": "jp", "calories": 450},
    )
    assert [r["name"] for r in user_client.get("/api/food/search?q=ラーメン").json()] == ["とんこつラーメン"]
    assert len(user_client.get("/api/food/search?q=rice").json()) == 1


def test_recent_and_frequent(user_client):
    user_client.post("/api/food/entries", json=entry(name="Coffee", calories=5))
    user_client.post("/api/food/entries", json=entry(name="Coffee", calories=5))
    user_client.post("/api/food/entries", json=entry(name="Croissant", calories=270))
    out = user_client.get("/api/food/recent").json()
    assert [r["name"] for r in out["recent"]] == ["Croissant", "Coffee"]
    assert [(r["name"], r["times_logged"]) for r in out["frequent"]] == [("Coffee", 2)]
    assert out["recent"][0]["basis_quantity"] == 80  # its own quantity is the basis


def test_custom_food_is_per_user_in_db(user_client):
    user_client.post("/api/food/custom", json={"name": "Mine", "calories": 1})
    db = SessionLocal()
    try:
        rows = db.query(CustomFood).all()
        assert [r.user_id for r in rows] == [user_client.user["user_id"]]
    finally:
        db.close()
