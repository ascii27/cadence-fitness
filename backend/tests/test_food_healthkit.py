"""Apple Health nutrition import (ASC-86): idempotency on external_id, dismissed
entries stay dismissed, totals include imports and exclude dismissed entries,
deletions from Health, edits are never overwritten, tenant isolation."""
from __future__ import annotations

import pytest

from app.db import SessionLocal
from app.models import User
from tests.conftest import make_user_client

DAY = "2026-11-28"


def hk(uuid: str, at: str = f"{DAY}T12:30:00+09:00", **kw):
    body = {"external_id": uuid, "logged_at": at, "name": "Chicken salad", "calories": 420,
            "protein_g": 35, "carbs_g": 12, "fat_g": 22, "source_name": "MyFitnessPal"}
    body.update(kw)
    return body


def _tokyo(client) -> None:
    db = SessionLocal()
    try:
        db.get(User, client.user["user_id"]).timezone = "Asia/Tokyo"
        db.commit()
    finally:
        db.close()


@pytest.fixture
def c():
    client = make_user_client(fresh=True)
    _tokyo(client)
    return client


def _import(c, entries=(), deleted=()):
    r = c.post("/api/food/entries/import", json={"entries": list(entries), "deleted": list(deleted)})
    assert r.status_code == 200, r.text
    return r.json()


def _day(c, day=DAY):
    return c.get(f"/api/food/day?date={day}").json()


def test_import_creates_healthkit_entries_in_meal_slots(c):
    res = _import(c, [
        hk("A", f"{DAY}T07:45:00+09:00", name="Oats", calories=300),
        hk("B"),
        hk("C", f"{DAY}T19:00:00+09:00", name="Dinner", calories=700),
        hk("D", f"{DAY}T22:30:00+09:00", name="Ice cream", calories=250),
    ])
    assert res == {"created": 4, "removed": 0, "dates": [DAY]}
    day = _day(c)
    by_name = {e["name"]: e for e in day["entries"]}
    assert by_name["Oats"]["meal"] == "breakfast"
    assert by_name["Chicken salad"]["meal"] == "lunch"
    assert by_name["Dinner"]["meal"] == "dinner"
    assert by_name["Ice cream"]["meal"] == "snack"
    e = by_name["Chicken salad"]
    assert e["source"] == "healthkit" and e["external_id"] == "B"
    assert "MyFitnessPal" in e["notes"]
    assert day["totals"]["calories"] == 300 + 420 + 700 + 250


def test_local_date_follows_user_timezone(c):
    # 23:30 UTC on the 27th is 08:30 on the 28th in Tokyo.
    _import(c, [hk("TZ", "2026-11-27T23:30:00Z")])
    day = _day(c)
    assert [e["external_id"] for e in day["entries"]] == ["TZ"]
    assert day["entries"][0]["meal"] == "breakfast"


def test_energy_only_entry(c):
    _import(c, [{"external_id": "E", "logged_at": f"{DAY}T12:00:00+09:00", "name": "Food", "calories": 150}])
    e = _day(c)["entries"][0]
    assert e["calories"] == 150 and e["protein_g"] is None


def test_import_is_idempotent(c):
    _import(c, [hk("A")])
    again = _import(c, [hk("A"), hk("A")])
    assert again["created"] == 0
    assert len(_day(c)["entries"]) == 1


def test_duplicates_within_one_batch_create_one(c):
    assert _import(c, [hk("A"), hk("A")])["created"] == 1


def test_dismissed_stays_dismissed_and_is_not_counted(c):
    _import(c, [hk("A"), hk("B", name="Soup", calories=200)])
    a = next(e for e in _day(c)["entries"] if e["external_id"] == "A")
    r = c.post(f"/api/food/entries/{a['id']}/dismiss")
    assert r.status_code == 200 and r.json()["dismissed_at"] is not None

    _import(c, [hk("A"), hk("B", name="Soup", calories=200)])
    day = _day(c)
    assert len(day["entries"]) == 2  # still listed, so it can be restored
    assert next(e for e in day["entries"] if e["external_id"] == "A")["dismissed_at"] is not None
    assert day["totals"]["calories"] == 200
    assert day["meals"]["lunch"]["calories"] == 200

    r = c.post(f"/api/food/entries/{a['id']}/undismiss")
    assert r.json()["dismissed_at"] is None
    assert _day(c)["totals"]["calories"] == 620


def test_dismiss_is_not_an_edit(c):
    _import(c, [hk("A")])
    e = _day(c)["entries"][0]
    c.patch(f"/api/food/entries/{e['id']}", json={"dismissed": True})
    assert _day(c)["entries"][0]["edited_at"] is None


def test_totals_mix_manual_and_imported(c):
    c.post("/api/food/entries", json={"meal": "lunch", "name": "Rice", "calories": 250, "local_date": DAY})
    _import(c, [hk("A")])
    assert _day(c)["totals"]["calories"] == 670


def test_user_edit_is_never_overwritten(c):
    _import(c, [hk("A")])
    e = _day(c)["entries"][0]
    r = c.patch(f"/api/food/entries/{e['id']}", json={"calories": 380, "name": "Half salad"})
    assert r.json()["edited_at"] is not None
    _import(c, [hk("A", calories=999)])
    e = _day(c)["entries"][0]
    assert e["calories"] == 380 and e["name"] == "Half salad"


def test_deleted_in_health_removes_unedited_imports_only(c):
    _import(c, [hk("A"), hk("B", name="Soup", calories=200), hk("C", name="Tea", calories=5)])
    entries = {e["external_id"]: e for e in _day(c)["entries"]}
    c.patch(f"/api/food/entries/{entries['B']['id']}", json={"calories": 180})
    c.post(f"/api/food/entries/{entries['C']['id']}/dismiss")
    res = _import(c, deleted=["A", "B", "C", "UNKNOWN"])
    assert res["removed"] == 2 and res["dates"] == [DAY]
    assert [e["external_id"] for e in _day(c)["entries"]] == ["B"]


def test_deleted_entry_is_not_reimported(c):
    _import(c, [hk("A")])
    e = _day(c)["entries"][0]
    c.delete(f"/api/food/entries/{e['id']}")
    assert _import(c, [hk("A")])["created"] == 0
    assert _day(c)["entries"] == []


def test_import_only_matches_healthkit_entries(c):
    # A manual entry that happens to carry the same external_id is not a match.
    c.post("/api/food/entries", json={"meal": "lunch", "name": "Rice", "calories": 250, "local_date": DAY,
                                      "external_id": "A"})
    assert _import(c, [hk("A")])["created"] == 1
    assert _import(c, deleted=["A"])["removed"] == 1
    assert [e["name"] for e in _day(c)["entries"]] == ["Rice"]


def test_dismissed_imports_are_not_recent_foods(c):
    _import(c, [hk("A", at="2026-11-30T12:00:00+09:00")])
    e = c.get("/api/food/day?date=2026-11-30").json()["entries"][0]
    c.post(f"/api/food/entries/{e['id']}/dismiss")
    names = [i["name"] for i in c.get("/api/food/recent").json()["recent"]]
    assert "Chicken salad" not in names


def test_tenant_isolation(c):
    other = make_user_client(fresh=True)
    _tokyo(other)
    _import(c, [hk("A")])
    # The same HealthKit UUID for another user is that user's own entry.
    assert _import(other, [hk("A", calories=111)])["created"] == 1
    assert _day(other)["totals"]["calories"] == 111
    assert _day(c)["totals"]["calories"] == 420
    # Deletes and dismisses never reach across users.
    assert _import(other, deleted=["A"])["removed"] == 1
    assert len(_day(c)["entries"]) == 1
    mine = _day(c)["entries"][0]
    assert other.post(f"/api/food/entries/{mine['id']}/dismiss").status_code == 404
    assert other.post(f"/api/food/entries/{mine['id']}/undismiss").status_code == 404


def test_import_validates(c):
    r = c.post("/api/food/entries/import", json={"entries": [{"external_id": "X", "logged_at": "2026-11-28T12:00:00Z",
                                                              "name": "Bad", "calories": -5}]})
    assert r.status_code == 422


def test_import_and_health_deletes_land_in_eva_feed(auth_client):
    from sqlalchemy import select

    from app.models import OutboxEvent

    r = auth_client.post("/api/food/entries/import", json={"entries": [hk("EVA1")]})
    assert r.status_code == 200
    auth_client.post("/api/food/entries/import", json={"deleted": ["EVA1"]})
    db = SessionLocal()
    try:
        events = list(db.execute(select(OutboxEvent).order_by(OutboxEvent.seq)).scalars())
    finally:
        db.close()
    logged = [e for e in events if e.event_type == "food_logged" and e.payload.get("source") == "healthkit"]
    assert logged
    entry_id = logged[-1].payload["entry_id"]
    assert any(e.event_type == "food_deleted" and e.payload.get("entry_id") == entry_id for e in events)
