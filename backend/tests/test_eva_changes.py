"""ASC-74 — Eva changes feed: paging, key handling, coached-only, 60 s settle, seq migration."""
from __future__ import annotations

from datetime import timedelta

import pytest
from sqlalchemy import create_engine, text

from app.config import Settings, get_settings
from app.db import SessionLocal, migrate
from app.main import app
from app.models import OutboxEvent, User, utcnow
from app.services import outbox
from app.services.users import get_owner
from tests.conftest import make_user_client

OLD = timedelta(minutes=5)


def _add(kind: str = "workout_logged", age: timedelta = OLD, user_id: str | None = None, **payload) -> int:
    """Enqueue an event through the real path, then backdate it. Returns its seq."""
    db = SessionLocal()
    try:
        user = db.get(User, user_id) if user_id else get_owner(db)
        ev = outbox.enqueue(db, user, kind, payload or {"n": 1})
        if ev is None:
            db.commit()
            return -1
        ev.created_at = utcnow() - age
        db.commit()
        return ev.seq
    finally:
        db.close()


def _get(client, headers, **params):
    return client.get("/api/eva/changes", params=params, headers=headers)


def test_empty_feed_returns_after_as_next(client, eva_headers):
    r = _get(client, eva_headers, after=7)
    assert r.status_code == 200
    assert r.json() == {"items": [], "next": 7, "more": False}


def test_item_shape(client, eva_headers, owner_id):
    seq = _add("milestone", milestone_type="streak", streak_days=7)
    body = _get(client, eva_headers).json()
    assert body["next"] == seq and body["more"] is False
    (item,) = body["items"]
    assert item["seq"] == seq
    assert item["kind"] == "milestone"
    assert item["occurred_at"].endswith("Z")
    assert item["data"] == {"milestone_type": "streak", "streak_days": 7, "user_id": owner_id}


def test_pages_across_after_and_more(client, eva_headers):
    seqs = [_add(n=i) for i in range(5)]
    assert seqs == sorted(seqs) and len(set(seqs)) == 5

    seen, after, calls = [], 0, 0
    while True:
        body = _get(client, eva_headers, after=after, limit=2).json()
        calls += 1
        seen += [i["seq"] for i in body["items"]]
        assert body["next"] >= after
        after = body["next"]
        if not body["more"]:
            break
    assert seen == seqs
    assert calls == 3  # 2 + 2 + 1
    # Caught up: nothing new, cursor stays put.
    assert _get(client, eva_headers, after=after).json() == {"items": [], "next": after, "more": False}


def test_exact_page_boundary_reports_no_more(client, eva_headers):
    for i in range(2):
        _add(n=i)
    body = _get(client, eva_headers, limit=2).json()
    assert len(body["items"]) == 2 and body["more"] is False


def test_limit_is_capped_at_200(client, eva_headers):
    db = SessionLocal()
    try:
        owner = get_owner(db)
        for i in range(201):
            ev = outbox.enqueue(db, owner, "workout_logged", {"n": i})
            ev.created_at = utcnow() - OLD
        db.commit()
    finally:
        db.close()
    body = _get(client, eva_headers, limit=1000).json()
    assert len(body["items"]) == 200 and body["more"] is True


def test_rows_younger_than_60s_are_held_back(client, eva_headers):
    old = _add(age=timedelta(seconds=61))
    _add(age=timedelta(seconds=10))
    body = _get(client, eva_headers).json()
    assert [i["seq"] for i in body["items"]] == [old]
    assert body["next"] == old and body["more"] is False


def test_excludes_non_coached_users(client, eva_headers, owner_id):
    other = make_user_client()
    uid = other.user["user_id"]
    # Not coached → never enqueued.
    assert _add(user_id=uid) == -1
    # Coached, then coaching turned off → enqueued but no longer served.
    db = SessionLocal()
    try:
        db.get(User, uid).eva_coached = True
        db.commit()
    finally:
        db.close()
    hidden = _add(user_id=uid)
    assert hidden > 0
    db = SessionLocal()
    try:
        db.get(User, uid).eva_coached = False
        db.commit()
    finally:
        db.close()
    shown = _add()
    items = _get(client, eva_headers).json()["items"]
    assert [i["seq"] for i in items] == [shown]
    assert all(i["data"]["user_id"] == owner_id for i in items)


def test_real_action_lands_in_feed(client, auth_client, eva_headers):
    """A user action writes the outbox row that the feed serves (once it settles)."""
    r = auth_client.put("/api/vitals/2026-11-28", json={"weight_kg": 80.0})
    assert r.status_code == 200, r.text
    # Too fresh to serve yet.
    assert _get(client, eva_headers).json()["items"] == []
    db = SessionLocal()
    try:
        for ev in db.query(OutboxEvent).all():
            ev.created_at = utcnow() - OLD
        db.commit()
    finally:
        db.close()
    kinds = [i["kind"] for i in _get(client, eva_headers).json()["items"]]
    assert "health_logged" in kinds


# ---- Key handling ----
def test_wrong_key_401(client):
    r = _get(client, {"Authorization": "Bearer nope"})
    assert r.status_code == 401


def test_missing_key_401(client):
    assert _get(client, {}).status_code == 401


def test_user_token_is_not_eva(client):
    user = make_user_client(fresh=False)
    assert user.get("/api/eva/changes").status_code == 401


@pytest.fixture
def no_eva_key():
    app.dependency_overrides[get_settings] = lambda: Settings(eva_app_key="")
    yield
    app.dependency_overrides.pop(get_settings, None)


def test_unset_key_closes_eva_routes_503(client, no_eva_key):
    for headers in ({}, {"Authorization": "Bearer "}, {"Authorization": "Bearer anything"}):
        assert _get(client, headers).status_code == 503
        assert client.get("/api/state", headers=headers).status_code == 503
        assert client.put("/api/routine", json={"days": []}, headers=headers).status_code == 503


def test_no_dev_default_for_eva_key(monkeypatch):
    monkeypatch.delenv("EVA_APP_KEY", raising=False)
    assert Settings(_env_file=None).eva_app_key == ""


# ---- Migration: existing outbox gets a seq ----
def test_migration_adds_seq_in_creation_order(tmp_path):
    eng = create_engine(f"sqlite:///{tmp_path}/old.db")
    with eng.begin() as c:
        c.execute(text(
            "CREATE TABLE outbox_events (outbox_id VARCHAR NOT NULL, user_id VARCHAR, event_type VARCHAR NOT NULL, "
            "payload JSON NOT NULL, status VARCHAR NOT NULL, created_at DATETIME NOT NULL, sent_at DATETIME, "
            "attempts INTEGER NOT NULL, next_attempt_at DATETIME, last_error TEXT, PRIMARY KEY (outbox_id))"
        ))
        c.execute(text("CREATE INDEX ix_outbox_events_status ON outbox_events (status)"))
        for oid, ts in (("b", "2026-07-02 10:00:00"), ("a", "2026-07-01 10:00:00"), ("c", "2026-07-03 10:00:00")):
            c.execute(text(
                "INSERT INTO outbox_events VALUES (:o, NULL, 'workout_logged', '{\"x\": 1}', 'sent', :t, NULL, 0, NULL, NULL)"
            ), {"o": oid, "t": ts})

    migrate(eng)
    migrate(eng)  # idempotent

    with eng.begin() as c:
        rows = c.execute(text("SELECT seq, outbox_id, payload FROM outbox_events ORDER BY seq")).all()
        sql = c.execute(text("SELECT sql FROM sqlite_master WHERE name='outbox_events'")).scalar()
        cols = {r[1] for r in c.execute(text("PRAGMA table_info(outbox_events)"))}
        idx = {r[1] for r in c.execute(text("PRAGMA index_list(outbox_events)"))}
        assert not c.execute(text("SELECT 1 FROM sqlite_master WHERE name='outbox_events_old'")).first()
        c.execute(text(
            "INSERT INTO outbox_events (outbox_id, event_type, payload, created_at) "
            "VALUES ('d', 'milestone', '{}', '2026-07-04 10:00:00')"
        ))
        new_seq = c.execute(text("SELECT seq FROM outbox_events WHERE outbox_id='d'")).scalar()
    assert [(r[0], r[1]) for r in rows] == [(1, "a"), (2, "b"), (3, "c")]
    assert rows[0][2] == '{"x": 1}'
    assert "AUTOINCREMENT" in sql
    assert cols == {"seq", "outbox_id", "user_id", "event_type", "payload", "created_at"}
    assert "ix_outbox_events_user_id" in idx and "ix_outbox_events_status" not in idx
    assert new_seq == 4


# ---- Migration: Jester delivery columns dropped, seq kept (ASC-78) ----
def test_migration_drops_delivery_columns_and_keeps_seq(tmp_path):
    """The ASC-74 shape (seq + Jester delivery state) loses the delivery columns.

    Existing seqs survive so hermes' saved cursor stays valid, and a seq whose
    row was deleted is never handed out again.
    """
    eng = create_engine(f"sqlite:///{tmp_path}/asc74.db")
    with eng.begin() as c:
        c.execute(text(
            "CREATE TABLE outbox_events (seq INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT, "
            "outbox_id VARCHAR NOT NULL UNIQUE, user_id VARCHAR, event_type VARCHAR NOT NULL, "
            "payload JSON NOT NULL, status VARCHAR, created_at DATETIME, sent_at DATETIME, "
            "attempts INTEGER, next_attempt_at DATETIME, last_error TEXT)"
        ))
        c.execute(text("CREATE INDEX ix_outbox_events_status ON outbox_events (status)"))
        c.execute(text("CREATE INDEX ix_outbox_events_user_id ON outbox_events (user_id)"))
        for oid in ("a", "b", "c", "d", "e"):
            c.execute(text(
                "INSERT INTO outbox_events (outbox_id, event_type, payload, status, created_at, attempts) "
                "VALUES (:o, 'workout_logged', '{}', 'sent', '2026-11-29 10:00:00', 1)"
            ), {"o": oid})
        # Gaps: one in the middle, and the newest row (seq 5) deleted outright.
        c.execute(text("DELETE FROM outbox_events WHERE outbox_id IN ('b', 'e')"))

    migrate(eng)
    migrate(eng)  # idempotent

    with eng.begin() as c:
        rows = c.execute(text("SELECT seq, outbox_id FROM outbox_events ORDER BY seq")).all()
        cols = {r[1] for r in c.execute(text("PRAGMA table_info(outbox_events)"))}
        idx = {r[1] for r in c.execute(text("PRAGMA index_list(outbox_events)"))}
        c.execute(text(
            "INSERT INTO outbox_events (outbox_id, event_type, payload, created_at) "
            "VALUES ('f', 'milestone', '{}', '2026-11-30 10:00:00')"
        ))
        new_seq = c.execute(text("SELECT seq FROM outbox_events WHERE outbox_id='f'")).scalar()
    assert [tuple(r) for r in rows] == [(1, "a"), (3, "c"), (4, "d")]
    assert cols == {"seq", "outbox_id", "user_id", "event_type", "payload", "created_at"}
    assert "ix_outbox_events_user_id" in idx and "ix_outbox_events_status" not in idx
    assert new_seq == 6
