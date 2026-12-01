"""Meal plan from the Eva wallboard and the PFC goal split (ASC-89)."""
from __future__ import annotations

import httpx
import pytest
from sqlalchemy import create_engine, text

from app.config import get_settings
from app.db import ensure_columns, ensure_goal_split, split_from_grams
from app.services import meal_plan

DAY = "2026-12-02"


def _meal(meal_id="oyakodon", **kw):
    m = {
        "meal_id": meal_id,
        "name": "Oyakodon",
        "servings": 1.25,
        "nutrition": {"calories": 650, "protein_g": 32, "fat_g": 18, "carbs_g": 85},
        "image_url": "https://example.test/oyakodon.jpg",
    }
    m.update(kw)
    return m


@pytest.fixture
def board(monkeypatch):
    """A fake board. `board.reply(fn)` sets how it answers; requests are recorded."""
    settings = get_settings()
    monkeypatch.setattr(settings, "board_cadence_token", "cadence-token")
    monkeypatch.setattr(settings, "board_url", "https://board.test/")

    class Board:
        requests: list[httpx.Request] = []
        handler = staticmethod(lambda req: httpx.Response(200, json={"day": DAY, "people": []}))

        def reply(self, fn):
            self.handler = fn

    b = Board()
    b.requests = []

    def handle(req: httpx.Request) -> httpx.Response:
        b.requests.append(req)
        return b.handler(req)

    monkeypatch.setattr(meal_plan, "transport", httpx.MockTransport(handle))
    return b


def _plan_for(user_id, slots=None, allowance=200):
    return {
        "day": DAY,
        "people": [
            {"user_id": "someone-else", "name": "Nozomi", "slots": {"breakfast": [_meal("toast")]}},
            {
                "user_id": user_id,
                "name": "Michael",
                "slots": slots if slots is not None else {"breakfast": [_meal()], "lunch": [], "dinner": []},
                "snack_allowance_kcal": allowance,
            },
        ],
    }


def test_plan_reads_the_users_slots_from_the_board(user_client, board):
    uid = user_client.user["user_id"]
    board.reply(lambda req: httpx.Response(200, json=_plan_for(uid)))
    r = user_client.get(f"/api/food/plan?date={DAY}")
    assert r.status_code == 200
    plan = r.json()
    assert plan["status"] == "ok" and plan["date"] == DAY
    assert [m["meal_id"] for m in plan["slots"]["breakfast"]] == ["oyakodon"]
    assert plan["slots"]["breakfast"][0]["nutrition"]["calories"] == 650
    assert plan["slots"]["lunch"] == [] and plan["slots"]["dinner"] == []
    assert plan["snack_allowance_kcal"] == 200

    req = board.requests[0]
    assert req.url.path == "/api/cadence/plan"
    assert req.url.params["day"] == DAY and req.url.params["user_id"] == uid
    assert req.headers["Authorization"] == "Bearer cadence-token"


def test_plan_defaults_to_today_and_handles_unplanned_and_unknown_people(user_client, board):
    board.reply(lambda req: httpx.Response(200, json={"day": req.url.params["day"], "people": []}))
    plan = user_client.get("/api/food/plan").json()
    assert plan["status"] == "ok"
    assert plan["slots"] == {"breakfast": [], "lunch": [], "dinner": []}
    assert plan["snack_allowance_kcal"] is None
    assert board.requests[0].url.params["day"] == plan["date"]


def test_plan_keeps_meals_still_being_estimated_and_skips_garbage(user_client, board):
    uid = user_client.user["user_id"]
    slots = {
        "breakfast": [_meal(nutrition=None, image_url=None)],
        "lunch": [{"name": "no id"}, _meal("soba", name="Soba")],
        "dinner": "nonsense",
    }
    board.reply(lambda req: httpx.Response(200, json=_plan_for(uid, slots)))
    plan = user_client.get(f"/api/food/plan?date={DAY}").json()
    assert plan["slots"]["breakfast"][0]["nutrition"] is None
    assert [m["meal_id"] for m in plan["slots"]["lunch"]] == ["soba"]
    assert plan["slots"]["dinner"] == []


@pytest.mark.parametrize(
    "answer",
    [
        lambda req: httpx.Response(500, text="boom"),
        lambda req: httpx.Response(401, json={"detail": "bad token"}),
        lambda req: httpx.Response(200, text="<html>"),
        lambda req: (_ for _ in ()).throw(httpx.ConnectError("down")),
    ],
)
def test_board_failures_never_break_the_food_log(user_client, board, answer):
    board.reply(answer)
    r = user_client.get(f"/api/food/plan?date={DAY}")
    assert r.status_code == 200
    assert r.json()["status"] == "unavailable"
    assert r.json()["slots"] == {"breakfast": [], "lunch": [], "dinner": []}


def test_plan_is_off_without_a_board_token(user_client, monkeypatch):
    monkeypatch.setattr(get_settings(), "board_cadence_token", "")
    plan = user_client.get(f"/api/food/plan?date={DAY}").json()
    assert plan["status"] == "off"


def test_plan_rejects_a_bad_date(user_client, board):
    assert user_client.get("/api/food/plan?date=tomorrow").status_code == 400


def test_entry_logged_from_the_plan_keeps_the_planned_meal_id(user_client):
    planned = {"meal": "breakfast", "name": "Oyakodon", "calories": 650, "protein_g": 32, "fat_g": 18,
               "carbs_g": 85, "unit_type": "count", "quantity": 1.25, "serving_description": "1.25 servings",
               "source": "meal_plan", "planned_meal_id": "oyakodon", "local_date": DAY}
    e = user_client.post("/api/food/entries", json=planned).json()
    assert e["source"] == "meal_plan" and e["planned_meal_id"] == "oyakodon"
    # A swap: something else, still pointing at the planned meal.
    swap = {"meal": "dinner", "name": "Ramen", "calories": 550, "source": "manual",
            "planned_meal_id": "curry", "local_date": DAY}
    s = user_client.post("/api/food/entries", json=swap).json()
    assert s["planned_meal_id"] == "curry" and s["source"] == "manual"
    day = user_client.get(f"/api/food/day?date={DAY}").json()
    assert {x["planned_meal_id"] for x in day["entries"]} == {"oyakodon", "curry"}


def test_planned_meal_id_reaches_the_eva_feed(auth_client):
    from tests.test_food_events import _events

    auth_client.post("/api/food/entries", json={"meal": "lunch", "name": "Soba", "calories": 400,
                                                "source": "meal_plan", "planned_meal_id": "soba", "local_date": DAY})
    assert _events("food_logged")[-1].payload["planned_meal_id"] == "soba"


# ---- Gram goals → PFC split migration ----
def test_split_from_grams_sums_to_100():
    assert split_from_grams(150, 60, 200) == (31, 28, 41)  # 600 / 540 / 800 kcal of 1940
    assert sum(split_from_grams(123, 45, 67)) == 100
    assert split_from_grams(100, None, 200) is None
    assert split_from_grams(0, 0, 0) is None


def test_gram_goals_migrate_to_a_split(tmp_path):
    eng = create_engine(f"sqlite:///{tmp_path}/goals.db")
    with eng.begin() as c:
        c.execute(text(
            "CREATE TABLE nutrition_goals (id VARCHAR PRIMARY KEY, user_id VARCHAR, effective_from VARCHAR, "
            "calories INTEGER, protein_g FLOAT, carbs_g FLOAT, fat_g FLOAT, updated_at DATETIME)"
        ))
        c.execute(text(
            "INSERT INTO nutrition_goals VALUES "
            "('a', 'u', '2026-11-01', 2200, 150, 200, 60, NULL), "
            "('b', 'u', '2026-11-20', 1900, 140, NULL, NULL, NULL), "
            "('c', 'u', '2026-11-25', 1800, NULL, NULL, NULL, NULL)"
        ))
    ensure_columns(eng)
    ensure_goal_split(eng)
    ensure_goal_split(eng)  # idempotent

    with eng.begin() as c:
        cols = {row[1] for row in c.execute(text("PRAGMA table_info(nutrition_goals)"))}
        rows = c.execute(text(
            "SELECT id, calories, protein_pct, fat_pct, carbs_pct FROM nutrition_goals ORDER BY id"
        )).all()
    assert not cols & {"protein_g", "carbs_g", "fat_g"}
    assert [tuple(r) for r in rows] == [
        ("a", 2200, 31, 28, 41),
        ("b", 1900, None, None, None),  # partial gram goals are dropped; calories stay
        ("c", 1800, None, None, None),
    ]
