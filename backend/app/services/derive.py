"""Derive today's session from the current routine, applying readiness swaps."""
from __future__ import annotations

from datetime import date, datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import Routine
from ..schemas import DerivedSession, Exercise
from .seed import MOBILITY_SWAP


def today_date() -> date:
    return datetime.now().date()


def day_of_week_for(d: date) -> str:
    return d.strftime("%A").lower()


def get_current_routine(db: Session, user_id: str) -> Routine | None:
    return db.execute(
        select(Routine).where(Routine.user_id == user_id, Routine.is_current.is_(True))
    ).scalars().first()


def _day_from_routine(routine: Routine, day_of_week: str) -> dict | None:
    for day in routine.days:
        if day.get("day_of_week") == day_of_week:
            return day
    return None


def _swap_session(day_of_week: str, block: dict, reason: str, version: int | None) -> DerivedSession:
    """Build a swapped DerivedSession from a fallback/mobility block dict."""
    return DerivedSession(
        day_of_week=day_of_week,
        session_type=block["session_type"],
        label=block["label"],
        modality=block.get("modality"),
        duration_minutes=block.get("duration_minutes"),
        exercises=[Exercise(**e) for e in block.get("exercises", [])],
        is_rest=False,
        swapped=True,
        swap_reason=reason,
        routine_version=version,
    )


def derive_session(
    routine: Routine | None,
    day_of_week: str,
    readiness: str | None = None,
    day_context: str | None = None,
) -> DerivedSession:
    """Build the session for a given weekday.

    Priority: joint_pain (mobility) > office-day fallback > planned session.
    An office day swaps a real workout for that day's `fallback_session`, or the
    universal mobility block when the day defines none. Rest days are unaffected.
    """
    version = routine.version if routine else None

    # Joint pain → substitute a mobility block regardless of the planned session.
    if readiness == "joint_pain":
        return _swap_session(day_of_week, MOBILITY_SWAP, "joint_pain", version)

    day = _day_from_routine(routine, day_of_week) if routine else None
    is_rest = day is None or day.get("session_type") == "rest"

    # Office day → minimum-viable fallback for a real workout (joint_pain wins above).
    if day_context == "office_day" and not is_rest:
        block = day.get("fallback_session") or MOBILITY_SWAP
        return _swap_session(day_of_week, block, "office_day", version)

    if is_rest:
        return DerivedSession(
            day_of_week=day_of_week,
            session_type="rest",
            label=(day.get("label") if day else "Rest") or "Rest",
            is_rest=True,
            routine_version=version,
        )

    return DerivedSession(
        day_of_week=day_of_week,
        session_type=day.get("session_type"),
        label=day.get("label"),
        modality=day.get("modality"),
        duration_minutes=day.get("duration_minutes"),
        exercises=[Exercise(**e) for e in day.get("exercises", [])],
        hr_zone=day.get("hr_zone"),
        hr_cap_bpm=day.get("hr_cap_bpm"),
        progression_rule=day.get("progression_rule"),
        is_rest=False,
        routine_version=version,
    )
