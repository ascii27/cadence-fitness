"""Repair of past logs corrupted by the old past-logging bug."""
from __future__ import annotations

from app.db import SessionLocal
from app.models import SessionLog
from app.services.repair import repair_log_sessions


def _row(db, date_str):
    return db.execute(
        SessionLog.__table__.select().where(SessionLog.session_date == date_str)
    ).first()


def test_repair_fixes_corrupted_past_log(auth_client):
    # Thursday 2026-07-02 is a run ("Easy Run"), but log it with today's
    # strength plan stamped on — exactly what the old bug produced.
    auth_client.post(
        "/api/sessions/log",
        json={
            "status": "completed",
            "duration_minutes": 30,
            "session_date": "2026-07-02",
            "session_type": "strength",
            "label": "Lower Body & Core",
        },
    )

    db = SessionLocal()
    try:
        fixed = repair_log_sessions(db)
    finally:
        db.close()
    assert fixed == 1

    row = _row(SessionLocal(), "2026-07-02")
    # Now reflects Thursday's actual planned session.
    assert row.session_type == "run"
    assert row.label == "Easy Run"


def test_repair_leaves_correct_rows_untouched_and_is_idempotent(auth_client):
    # Log Thursday correctly (as the fixed code does).
    day = auth_client.get("/api/sessions/day/2026-07-02").json()["session"]
    auth_client.post(
        "/api/sessions/log",
        json={
            "status": "completed",
            "duration_minutes": 30,
            "session_date": "2026-07-02",
            "session_type": day["session_type"],
            "label": day["label"],
        },
    )

    db = SessionLocal()
    try:
        assert repair_log_sessions(db) == 0  # nothing to fix
        assert repair_log_sessions(db) == 0  # idempotent
    finally:
        db.close()


def test_repair_preserves_joint_pain_swap(auth_client):
    # Joint pain swaps the session to mobility; re-deriving with the stored
    # readiness must keep it a mobility swap, not revert to the planned run.
    auth_client.post(
        "/api/sessions/readiness",
        json={"readiness": "joint_pain", "session_date": "2026-07-02"},
    )
    auth_client.post(
        "/api/sessions/log",
        json={
            "status": "completed",
            "duration_minutes": 30,
            "session_date": "2026-07-02",
            "session_type": "run",  # wrong: stamped, ignores the swap
            "label": "Easy Run",
        },
    )

    db = SessionLocal()
    try:
        repair_log_sessions(db)
    finally:
        db.close()

    row = _row(SessionLocal(), "2026-07-02")
    assert row.session_type == "mobility"
