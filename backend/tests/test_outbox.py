"""M1.5 — outbox drain worker: success, retry/backoff, terminal failure."""
from __future__ import annotations

import app.services.jester as jester_mod
from app.config import get_settings
from app.db import SessionLocal
from app.models import OutboxEvent
from app.services import outbox


def _enqueue(payload_type="workout_logged"):
    from app.services.users import get_owner

    db = SessionLocal()
    try:
        outbox.enqueue(db, get_owner(db), payload_type, {"hello": "world"})
        db.commit()
    finally:
        db.close()


async def test_drain_success(monkeypatch):
    sent = []

    async def fake_send(settings, event_type, payload):
        sent.append((event_type, payload))

    monkeypatch.setattr(jester_mod, "send_event", fake_send)
    _enqueue()

    db = SessionLocal()
    try:
        n = await outbox.drain_once(db, get_settings())
        assert n == 1
        ev = db.query(OutboxEvent).first()
        assert ev.status == "sent"
        assert ev.sent_at is not None
    finally:
        db.close()
    # Single Jester item type; the kind rides in the envelope.
    assert sent
    item_type, body = sent[0]
    assert item_type == "cadence_event"
    assert body["event_type"] == "workout_logged"
    assert body["data"]["hello"] == "world"
    assert body["data"]["user_id"]  # which account the event is about
    assert "occurred_at" in body


async def test_drain_failure_retries(monkeypatch):
    async def fake_send(settings, event_type, payload):
        raise RuntimeError("jester down")

    monkeypatch.setattr(jester_mod, "send_event", fake_send)
    _enqueue()

    db = SessionLocal()
    try:
        await outbox.drain_once(db, get_settings())
        ev = db.query(OutboxEvent).first()
        assert ev.status == "pending"
        assert ev.attempts == 1
        assert ev.next_attempt_at is not None
        assert "jester down" in (ev.last_error or "")
    finally:
        db.close()


async def test_drain_terminal_failure(monkeypatch):
    async def fake_send(settings, event_type, payload):
        raise RuntimeError("nope")

    monkeypatch.setattr(jester_mod, "send_event", fake_send)
    _enqueue()

    # Force attempts to the threshold, clearing backoff each round.
    db = SessionLocal()
    try:
        for _ in range(outbox.MAX_ATTEMPTS):
            ev = db.query(OutboxEvent).first()
            ev.next_attempt_at = None
            db.commit()
            await outbox.drain_once(db, get_settings())
        ev = db.query(OutboxEvent).first()
        assert ev.status == "failed"
        assert ev.attempts == outbox.MAX_ATTEMPTS
    finally:
        db.close()
