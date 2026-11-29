"""Delay: push a day's session forward one day.

A delay is a date-specific override layered on top of the routine-derived plan.
The source day (`from_date`) becomes rest; the target day (`to_date` = source+1)
takes the moved session and loses whatever it had planned. Delays are stored as
first-class records and consulted during derivation and streak math.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import SessionDelay, utcnow
from ..schemas import DerivedSession
from .derive import day_of_week_for, derive_session


class DelayNotAllowed(Exception):
    """Raised when a delay is requested for an ineligible day; message is the reason."""


class DelayNotFound(Exception):
    """Raised when reverting a missing or already-reverted delay."""


@dataclass
class DelayInfo:
    delay_id: str
    direction: str  # "away" (source, now rest) | "incoming" (target, moved session)
    from_date: str
    to_date: str


def _iso(d: date) -> str:
    return d.isoformat()


def active_delays(db: Session, user_id: str) -> list[SessionDelay]:
    return db.execute(
        select(SessionDelay).where(
            SessionDelay.user_id == user_id, SessionDelay.reverted_at.is_(None)
        )
    ).scalars().all()


def _rest_session(dow: str, version: int | None) -> DerivedSession:
    return DerivedSession(
        day_of_week=dow, session_type="rest", label="Rest", is_rest=True, routine_version=version
    )


def resolve_day(db: Session, user_id: str, d: date, routine, readiness, day_context=None):
    """Return (session, DelayInfo|None) for a date, applying any active delay."""
    iso = _iso(d)
    version = routine.version if routine else None
    for dl in active_delays(db, user_id):
        if dl.to_date == iso:
            src = date.fromisoformat(dl.from_date)
            session = derive_session(routine, day_of_week_for(src), readiness, day_context)
            return session, DelayInfo(dl.delay_id, "incoming", dl.from_date, dl.to_date)
        if dl.from_date == iso:
            return _rest_session(day_of_week_for(d), version), DelayInfo(
                dl.delay_id, "away", dl.from_date, dl.to_date
            )
    return derive_session(routine, day_of_week_for(d), readiness, day_context), None


def _involved_dates(db: Session, user_id: str) -> set[str]:
    dates: set[str] = set()
    for dl in active_delays(db, user_id):
        dates.add(dl.from_date)
        dates.add(dl.to_date)
    return dates


def _ineligible_reason(
    db: Session, user_id: str, d: date, today, has_log: bool, routine
) -> str | None:
    if routine is None:
        return "No active routine"
    if today is not None and d < today:
        return "Past days can't be delayed"
    if derive_session(routine, day_of_week_for(d)).is_rest:
        return "Rest days can't be delayed"
    involved = _involved_dates(db, user_id)
    if _iso(d) in involved:
        return "This session is already part of a delay"
    if _iso(d + timedelta(days=1)) in involved:
        return "The next day is already part of a delay"
    if has_log:
        return "A logged session can't be delayed"
    return None


def can_delay(
    db: Session, user_id: str, d: date, today=None, has_log: bool = False, routine=None
) -> bool:
    return _ineligible_reason(db, user_id, d, today, has_log, routine) is None


def excused_dates(db: Session, user_id: str) -> set[str]:
    """Source dates of active delays — excused (rest) for streak purposes."""
    return {dl.from_date for dl in active_delays(db, user_id)}


def extra_planned_dates(db: Session, user_id: str) -> set[str]:
    """Target dates of active delays — count as planned workout days."""
    return {dl.to_date for dl in active_delays(db, user_id)}


def revert_delay(db: Session, user_id: str, delay_id: str) -> SessionDelay:
    """Soft-delete an active delay, restoring both days. Does not commit."""
    dl = db.get(SessionDelay, delay_id)
    if dl is None or dl.user_id != user_id or dl.reverted_at is not None:
        raise DelayNotFound(delay_id)
    dl.reverted_at = utcnow()
    db.flush()
    return dl


def create_delay(
    db: Session,
    user_id: str,
    d: date,
    routine,
    readiness=None,
    today=None,
    has_log: bool = False,
) -> SessionDelay:
    """Insert a delay moving date `d`'s session to `d+1`. Validates; does not commit."""
    reason = _ineligible_reason(db, user_id, d, today, has_log, routine)
    if reason is not None:
        raise DelayNotAllowed(reason)
    to_d = d + timedelta(days=1)
    moved = derive_session(routine, day_of_week_for(d), readiness)
    negated = derive_session(routine, day_of_week_for(to_d), None)
    delay = SessionDelay(
        user_id=user_id,
        from_date=_iso(d),
        to_date=_iso(to_d),
        session_type=moved.session_type,
        label=moved.label,
        negated_type=negated.session_type,
        negated_label=negated.label,
        routine_version=routine.version if routine else None,
    )
    db.add(delay)
    db.flush()
    return delay
