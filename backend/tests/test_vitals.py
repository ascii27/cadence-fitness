"""Vitals service: upsert semantics, partial fields, and recent ordering."""
from __future__ import annotations

from app.db import SessionLocal
from app.services import vitals
from app.services.users import get_owner

D1 = "2026-07-10"
D2 = "2026-07-11"


def test_get_missing_returns_none():
    db = SessionLocal()
    try:
        assert vitals.get_entry(db, get_owner(db).user_id, D1) is None
    finally:
        db.close()


def test_upsert_creates_then_updates_same_row():
    db = SessionLocal()
    try:
        e = vitals.upsert_entry(db, get_owner(db).user_id, D1, {"weight_kg": 80.5, "sleep_minutes": 445})
        db.commit()
        assert e.weight_kg == 80.5
        assert e.sleep_minutes == 445

        # Second save for the same date updates the row, not a new one.
        e2 = vitals.upsert_entry(db, get_owner(db).user_id, D1, {"weight_kg": 80.1})
        db.commit()
        assert e2.entry_id == e.entry_id
        assert e2.weight_kg == 80.1
        assert len(vitals.recent_entries(db, get_owner(db).user_id, 50)) == 1
    finally:
        db.close()


def test_partial_save_does_not_clear_other_fields():
    db = SessionLocal()
    try:
        vitals.upsert_entry(db, get_owner(db).user_id, D1, {"systolic": 118, "diastolic": 76})
        db.commit()
        # A weight-only save must leave BP untouched.
        e = vitals.upsert_entry(db, get_owner(db).user_id, D1, {"weight_kg": 79.9})
        db.commit()
        assert e.weight_kg == 79.9
        assert e.systolic == 118
        assert e.diastolic == 76
    finally:
        db.close()


def test_recent_entries_newest_first():
    db = SessionLocal()
    try:
        vitals.upsert_entry(db, get_owner(db).user_id, D1, {"weight_kg": 80})
        vitals.upsert_entry(db, get_owner(db).user_id, D2, {"weight_kg": 81})
        db.commit()
        rows = vitals.recent_entries(db, get_owner(db).user_id, 14)
        assert [r.entry_date for r in rows] == [D2, D1]
    finally:
        db.close()
