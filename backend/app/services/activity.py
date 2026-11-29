"""Activity: daily Apple Health totals and workouts from other apps (ASC-73).

One row per (user, date). Values are always imported, never typed, so an
import replaces the day. Mutators flush but never commit — routers own the
transaction (matching services/vitals).

Credit: a planned day with no typed log counts as `partial` for streaks and
adherence when Health shows real activity that day — a workout of at least
MIN_WORKOUT_MINUTES, or steps reaching the user's step goal. A typed log
(any status, even `missed`) always wins. Rest days are never credited.

Activity never goes to Jester/Eva: no outbox events, and /api/state stays
logs-only.
"""
from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import ActivityDay, User, utcnow

MIN_WORKOUT_MINUTES = 10
DEFAULT_STEP_GOAL = 10000
METRICS = ("steps", "distance_m", "exercise_minutes", "active_energy_kcal", "stand_hours")


def step_goal(user: User) -> int:
    return DEFAULT_STEP_GOAL if user.step_goal is None else user.step_goal


def credit_for(row: ActivityDay | None, goal: int) -> str | None:
    """What about this day would credit a planned session: 'workout', 'steps' or None."""
    if row is None:
        return None
    if any((w.get("duration_minutes") or 0) >= MIN_WORKOUT_MINUTES for w in row.workouts or []):
        return "workout"
    if goal > 0 and (row.steps or 0) >= goal:
        return "steps"
    return None


def get_day(db: Session, user_id: str, activity_date: str) -> ActivityDay | None:
    return db.execute(
        select(ActivityDay).where(
            ActivityDay.user_id == user_id, ActivityDay.activity_date == activity_date
        )
    ).scalars().first()


def days_between(db: Session, user_id: str, start: str, end: str) -> list[ActivityDay]:
    return db.execute(
        select(ActivityDay)
        .where(
            ActivityDay.user_id == user_id,
            ActivityDay.activity_date >= start,
            ActivityDay.activity_date <= end,
        )
        .order_by(ActivityDay.activity_date)
    ).scalars().all()


def credited_dates(db: Session, user: User) -> set[str]:
    """Dates whose activity would credit a planned day (planning is checked by streaks)."""
    goal = step_goal(user)
    rows = db.execute(select(ActivityDay).where(ActivityDay.user_id == user.user_id)).scalars().all()
    return {r.activity_date for r in rows if credit_for(r, goal)}


def import_day(db: Session, user_id: str, activity_date: str, data: dict) -> tuple[ActivityDay | None, bool]:
    """Replace one day's activity with Health's values. Returns (row, changed).

    No row is created for a day with nothing in it. Does not commit.
    """
    values = {f: data.get(f) for f in METRICS}
    workouts = sorted(data.get("workouts") or [], key=lambda w: w.get("start") or "")
    row = get_day(db, user_id, activity_date)
    if row is None:
        if all(v is None for v in values.values()) and not workouts:
            return None, False
        row = ActivityDay(user_id=user_id, activity_date=activity_date, workouts=[])
        db.add(row)

    changed = False
    for field, value in values.items():
        if getattr(row, field) != value:
            setattr(row, field, value)
            changed = True
    if (row.workouts or []) != workouts:
        row.workouts = workouts
        changed = True
    if changed:
        row.updated_at = utcnow()
    db.flush()
    return row, changed
