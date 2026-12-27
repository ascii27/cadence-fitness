"""Vitals: daily health entries (weight, blood pressure, sleep).

A vitals entry is one row per (user, calendar date), independent of workouts.
Mutators flush but never commit — routers own the transaction (matching
services/delays).

Provenance: `field_sources` records, per field, whether the stored value was
typed (`manual`) or imported from Apple Health (`healthkit`). Manual wins:
an import only writes a field that is empty or was last set by HealthKit.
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

# Fields Apple Health can supply, with the same bounds as manual entry.
IMPORT_BOUNDS = {
    "weight_kg": (20, 400),
    "systolic": (60, 260),
    "diastolic": (40, 160),
    "pulse": (30, 220),
    "sleep_minutes": (0, 1440),
}


class VitalsValidationError(Exception):
    """Raised for range failures not caught by the Pydantic schema."""


def get_entry(db: Session, user_id: str, entry_date: str) -> HealthEntry | None:
    return db.execute(
        select(HealthEntry).where(
            HealthEntry.user_id == user_id, HealthEntry.entry_date == entry_date
        )
    ).scalars().first()


def recent_entries(db: Session, user_id: str, limit: int = 14) -> list[HealthEntry]:
    return db.execute(
        select(HealthEntry)
        .where(HealthEntry.user_id == user_id)
        .order_by(HealthEntry.entry_date.desc())
        .limit(limit)
    ).scalars().all()


def _field_source(entry: HealthEntry, field: str) -> str | None:
    """Who last set `field`: 'manual', 'healthkit', or None if it is empty."""
    if getattr(entry, field) is None:
        return None
    return (entry.field_sources or {}).get(field, "manual")


def _recompute_source(entry: HealthEntry) -> None:
    """`healthkit` only if every set metric came from HealthKit."""
    sources = {_field_source(entry, f) for f in EDITABLE_FIELDS} - {None}
    entry.source = "healthkit" if sources == {"healthkit"} else "manual"


def _get_or_create(db: Session, user_id: str, entry_date: str) -> HealthEntry:
    entry = get_entry(db, user_id, entry_date)
    if entry is None:
        entry = HealthEntry(user_id=user_id, entry_date=entry_date, field_sources={})
        db.add(entry)
    return entry


def upsert_entry(db: Session, user_id: str, entry_date: str, data: dict) -> HealthEntry:
    """Find-or-create the entry for `entry_date` and apply provided fields.

    Only keys present in `data` are written, so a partial save (e.g. weight only)
    never clears the day's other metrics. Each written field is marked manual.
    Does not commit.
    """
    entry = _get_or_create(db, user_id, entry_date)
    sources = dict(entry.field_sources or {})
    for field in EDITABLE_FIELDS:
        if field in data:
            setattr(entry, field, data[field])
            sources[field] = "manual"
    entry.field_sources = sources
    _recompute_source(entry)
    entry.updated_at = utcnow()
    db.flush()
    return entry


def _in_bounds(field: str, value) -> bool:
    lo, hi = IMPORT_BOUNDS[field]
    return value is not None and lo <= value <= hi


def import_entry(db: Session, user_id: str, entry_date: str, data: dict) -> tuple[HealthEntry | None, bool]:
    """Merge one day of Apple Health values. Returns (entry, changed).

    A value is written only if the stored field is empty or was last set by
    HealthKit (manual wins). Out-of-range values are ignored. No row is
    created for a day with nothing to write. Does not commit.
    """
    values = {f: data.get(f) for f in IMPORT_BOUNDS if _in_bounds(f, data.get(f))}
    if "weight_kg" in values:
        values["weight_kg"] = round(float(values["weight_kg"]), 1)
    entry = get_entry(db, user_id, entry_date)
    if not values:
        return entry, False
    if entry is None:
        entry = _get_or_create(db, user_id, entry_date)

    sources = dict(entry.field_sources or {})
    changed = False
    for field, value in values.items():
        if _field_source(entry, field) == "manual":
            continue
        if getattr(entry, field) != value:
            setattr(entry, field, value)
            changed = True
        sources[field] = "healthkit"
    entry.field_sources = sources
    _recompute_source(entry)
    if changed:
        entry.updated_at = utcnow()
    db.flush()
    return entry, changed
