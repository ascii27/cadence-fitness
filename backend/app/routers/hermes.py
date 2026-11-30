"""hermes incremental pull (ASC-63): workouts, vitals and food changed since a time.

Cadence is the system of record for health, fitness and food data. hermes keeps
a derived copy for reasoning and refreshes it on a schedule by paging these
feeds. They are GET-only and open to the read-only `HERMES_READ_KEY` (or the Eva
key), so a leaked hermes key cannot write.

Each feed is per user (`?user_id=`, default the owner, Eva-coached users only)
and works the same way:

* `updated_since` is inclusive. Pass back the previous page's `next`; the last
  row repeats once, so upsert by the natural key (`log_id`, `entry_date`, `id`).
* No `updated_since` → everything, oldest change first (the first full pull).
* `more: true` → call again at once with `next`.
* Rows changed in the last `SETTLE_SECONDS` are held back, so a row committed
  late with an earlier `updated_at` cannot be stepped past by the cursor.

Apple Health activity days and daily metrics are not served here: they are
never sent to Eva or hermes.
"""
from __future__ import annotations

from datetime import datetime, timedelta
from typing import Optional

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..auth import reader_target_user, require_reader
from ..db import get_db
from ..models import FoodEntry, HealthEntry, SessionLog, User, utcnow
from ..schemas import HealthEntryOut, SessionLogOut
from ..schemas_food import FoodEntryOut
from ..services.food import to_naive_utc

router = APIRouter(prefix="/api/hermes", tags=["hermes"], dependencies=[Depends(require_reader)])

MAX_LIMIT = 500
SETTLE_SECONDS = 60  # same rule as GET /api/eva/changes


class WorkoutsFeedOut(BaseModel):
    items: list[SessionLogOut]
    next: Optional[datetime] = None
    more: bool


class VitalsFeedOut(BaseModel):
    items: list[HealthEntryOut]
    next: Optional[datetime] = None
    more: bool


class FoodFeedOut(BaseModel):
    items: list[FoodEntryOut]
    next: Optional[datetime] = None
    more: bool


def _page(db: Session, model, key_col, user: User, updated_since: datetime | None, limit: int):
    """One page of `model` rows for `user`, ordered by (updated_at, key)."""
    cutoff = utcnow() - timedelta(seconds=SETTLE_SECONDS)
    stmt = select(model).where(model.user_id == user.user_id, model.updated_at <= cutoff)
    if updated_since is not None:
        stmt = stmt.where(model.updated_at >= to_naive_utc(updated_since))
    rows = list(db.execute(stmt.order_by(model.updated_at, key_col).limit(limit + 1)).scalars())
    more = len(rows) > limit
    rows = rows[:limit]
    return rows, (rows[-1].updated_at if rows else updated_since), more


_since = Query(default=None, description="Inclusive; ISO-8601. Pass back the previous page's `next`.")
_limit = Query(default=MAX_LIMIT, ge=1, le=MAX_LIMIT)


@router.get("/workouts", response_model=WorkoutsFeedOut)
async def workouts(
    updated_since: datetime | None = _since,
    limit: int = _limit,
    user: User = Depends(reader_target_user),
    db: Session = Depends(get_db),
) -> WorkoutsFeedOut:
    """Session logs (workouts) changed since a time. Natural key: `log_id`."""
    rows, nxt, more = _page(db, SessionLog, SessionLog.log_id, user, updated_since, limit)
    return WorkoutsFeedOut(items=[SessionLogOut.model_validate(r) for r in rows], next=nxt, more=more)


@router.get("/vitals", response_model=VitalsFeedOut)
async def vitals(
    updated_since: datetime | None = _since,
    limit: int = _limit,
    user: User = Depends(reader_target_user),
    db: Session = Depends(get_db),
) -> VitalsFeedOut:
    """Daily vitals (weight, blood pressure, sleep) changed since a time. Natural key: `entry_date`."""
    rows, nxt, more = _page(db, HealthEntry, HealthEntry.entry_date, user, updated_since, limit)
    return VitalsFeedOut(items=[HealthEntryOut.model_validate(r) for r in rows], next=nxt, more=more)


@router.get("/food", response_model=FoodFeedOut)
async def food(
    updated_since: datetime | None = _since,
    limit: int = _limit,
    user: User = Depends(reader_target_user),
    db: Session = Depends(get_db),
) -> FoodFeedOut:
    """Food log entries changed since a time, soft deletes included (`deleted_at`). Natural key: `id`."""
    rows, nxt, more = _page(db, FoodEntry, FoodEntry.id, user, updated_since, limit)
    return FoodFeedOut(items=[FoodEntryOut.model_validate(r) for r in rows], next=nxt, more=more)
