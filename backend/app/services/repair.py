"""One-time, idempotent data repair for logs corrupted by an earlier bug.

Past sessions logged before the fix had *today's* session_type/label stamped
onto them (the log form loaded the current day's plan rather than the target
day's). Every log still stores the correct `day_of_week`, so the planned
session for that weekday can be re-derived deterministically and the stored
type/label corrected. Safe to run repeatedly: it only writes rows that
actually disagree with the re-derived plan.
"""
from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import SessionLog
from .derive import derive_session, get_current_routine


def repair_log_sessions(db: Session) -> int:
    """Re-derive session_type/label for logs whose stored plan is wrong.

    Only touches rows for the current routine version (or with no version),
    since re-deriving an older routine's day from the current routine would
    itself be wrong. Returns the number of rows corrected.
    """
    from ..models import User

    fixed = 0
    for user_id in db.execute(select(User.user_id)).scalars().all():
        fixed += _repair_user(db, user_id)
    if fixed:
        db.commit()
    return fixed


def _repair_user(db: Session, user_id: str) -> int:
    routine = get_current_routine(db, user_id)
    if routine is None:
        return 0
    current_version = routine.version

    fixed = 0
    for log in db.execute(select(SessionLog).where(SessionLog.user_id == user_id)).scalars():
        if log.routine_version not in (None, current_version):
            continue
        derived = derive_session(routine, log.day_of_week, log.readiness)
        if log.session_type == derived.session_type and log.label == derived.label:
            continue
        log.session_type = derived.session_type
        log.label = derived.label
        fixed += 1
    return fixed
