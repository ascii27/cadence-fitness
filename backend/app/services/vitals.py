"""Vitals: daily health entries (weight, blood pressure, sleep).

A vitals entry is one row per calendar date, independent of workouts. Mutators
flush but never commit — routers own the transaction (matching services/delays).
"""
from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import HealthEntry, utcnow

# Fields a client may set on an entry (everything except identity/timestamps).
EDITABLE_FIELDS = (
    "weight_kg",
    "systolic",
    "diastolic",
    "pulse",
    "sleep_minutes",
    "sleep_quality",
    "notes",
)


class VitalsValidationError(Exception):
    """Raised for range failures not caught by the Pydantic schema."""


def get_entry(db: Session, entry_date: str) -> HealthEntry | None:
    return db.execute(
        select(HealthEntry).where(HealthEntry.entry_date == entry_date)
    ).scalars().first()


def recent_entries(db: Session, limit: int = 14) -> list[HealthEntry]:
    return db.execute(
        select(HealthEntry).order_by(HealthEntry.entry_date.desc()).limit(limit)
    ).scalars().all()


def upsert_entry(db: Session, entry_date: str, data: dict) -> HealthEntry:
    """Find-or-create the entry for `entry_date` and apply provided fields.

    Only keys present in `data` are written, so a partial save (e.g. weight only)
    never clears the day's other metrics. Does not commit.
    """
    entry = get_entry(db, entry_date)
    if entry is None:
        entry = HealthEntry(entry_date=entry_date)
        db.add(entry)
    for field in EDITABLE_FIELDS:
        if field in data:
            setattr(entry, field, data[field])
    entry.source = "manual"
    entry.updated_at = utcnow()
    db.flush()
    return entry
