"""Health metrics: generic daily Apple Health readings, one row per (user, date, key).

Always imported, never typed. Mutators flush but never commit.
"""
from __future__ import annotations

import re

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import HealthMetric, utcnow

KEY_RE = re.compile(r"^[a-z][a-z0-9_]{0,63}$")


def import_day(db: Session, user_id: str, metric_date: str, metrics: dict) -> bool:
    """Apply one day's readings. `None` deletes that key; absent keys are kept.

    Returns whether anything changed.
    """
    existing = {
        m.metric: m
        for m in db.execute(
            select(HealthMetric).where(
                HealthMetric.user_id == user_id, HealthMetric.metric_date == metric_date
            )
        ).scalars()
    }
    changed = False
    for key, reading in metrics.items():
        if not KEY_RE.match(key):
            continue
        row = existing.get(key)
        if reading is None:
            if row is not None:
                db.delete(row)
                changed = True
            continue
        value, unit = float(reading["value"]), reading.get("unit")
        if row is None:
            db.add(HealthMetric(user_id=user_id, metric_date=metric_date, metric=key, value=value, unit=unit))
            changed = True
        elif row.value != value or row.unit != unit:
            row.value, row.unit, row.updated_at = value, unit, utcnow()
            changed = True
    db.flush()
    return changed


def day(db: Session, user_id: str, metric_date: str) -> dict[str, dict]:
    rows = db.execute(
        select(HealthMetric)
        .where(HealthMetric.user_id == user_id, HealthMetric.metric_date == metric_date)
        .order_by(HealthMetric.metric)
    ).scalars()
    return {r.metric: {"value": r.value, "unit": r.unit} for r in rows}


def series(db: Session, user_id: str, start: str, end: str, keys: list[str] | None) -> list[HealthMetric]:
    q = select(HealthMetric).where(
        HealthMetric.user_id == user_id,
        HealthMetric.metric_date >= start,
        HealthMetric.metric_date <= end,
    )
    if keys:
        q = q.where(HealthMetric.metric.in_(keys))
    return db.execute(q.order_by(HealthMetric.metric_date, HealthMetric.metric)).scalars().all()
