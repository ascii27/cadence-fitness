"""Session endpoints: today derivation, readiness, logging, history."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..auth import acting_user, require_user
from ..db import get_db
from ..models import SessionLog, User, utcnow
from ..schemas import (
    DayContextIn,
    DelayInfoOut,
    DelayIn,
    LogCreateIn,
    LogPatchIn,
    LogSaveResult,
    ReadinessIn,
    SessionLogOut,
    TodayOut,
)
from ..schemas import ActivityDayOut
from ..services import activity, delays, outbox, streaks
from ..services.derive import (
    day_of_week_for,
    derive_session,
    get_current_routine,
)
from ..services.users import today_for

router = APIRouter(prefix="/api/sessions", tags=["sessions"])


def _find_log_for_date(db: Session, user_id: str, session_date: str) -> SessionLog | None:
    return db.execute(
        select(SessionLog)
        .where(SessionLog.user_id == user_id, SessionLog.session_date == session_date)
        .order_by(SessionLog.logged_at.desc())
    ).scalars().first()


def _current_streak(db: Session, user: User, today=None) -> int:
    routine = get_current_routine(db, user.user_id)
    logs = db.execute(select(SessionLog).where(SessionLog.user_id == user.user_id)).scalars().all()
    return streaks.compute_current_streak(
        streaks.planned_days(routine),
        streaks.with_activity_credit(streaks.status_by_date(logs), activity.credited_dates(db, user)),
        today or today_for(user),
        excused=delays.excused_dates(db, user.user_id),
        extra_planned=delays.extra_planned_dates(db, user.user_id),
    )


def _activity_fields(db: Session, user: User, date_str: str, session, has_log: bool) -> dict:
    """The day's Health activity, and the credit it gives (planned + unlogged only)."""
    row = activity.get_day(db, user.user_id, date_str)
    if row is None:
        return {"activity": None, "activity_credit": None}
    credit = activity.credit_for(row, activity.step_goal(user))
    out = ActivityDayOut.model_validate(row).model_copy(update={"credit": credit})
    counts = credit if (credit and not has_log and not session.is_rest) else None
    return {"activity": out, "activity_credit": counts}


def _build_day(db: Session, user: User, d, today=None) -> TodayOut:
    """Derive the session for a date, with its log if one exists.

    `today` anchors past/today/future relativity and the streak grace day. It
    defaults to the user's local date (profile timezone) but is overridden by
    the client's local date on /today.
    """
    date_str = d.isoformat()
    routine = get_current_routine(db, user.user_id)
    existing = _find_log_for_date(db, user.user_id, date_str)
    readiness = existing.readiness if existing else None
    day_context = existing.day_context if existing else "normal"
    session, delay_info = delays.resolve_day(db, user.user_id, d, routine, readiness, day_context)
    has_log = existing is not None and existing.status is not None
    log_out = SessionLogOut.model_validate(existing) if has_log else None

    today = today or today_for(user)
    relativity = "today" if d == today else ("past" if d < today else "future")
    return TodayOut(
        session_date=date_str,
        session=session,
        log=log_out,
        readiness_answered=readiness is not None,
        streak=_current_streak(db, user, today),
        relativity=relativity,
        can_delay=delays.can_delay(db, user.user_id, d, today=today, has_log=has_log, routine=routine),
        delay=DelayInfoOut(**vars(delay_info)) if delay_info else None,
        day_context=day_context or "normal",
        **_activity_fields(db, user, date_str, session, has_log),
    )


@router.get("/today", response_model=TodayOut)
async def today(
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
    date: str | None = Query(default=None),
) -> TodayOut:
    # The browser passes its local date; the server clock (UTC) may be on a
    # different calendar day near midnight. Honor the client's day as "today".
    if date is None:
        d = today_for(user)
    else:
        try:
            d = _parse(date)
        except ValueError:
            raise HTTPException(status_code=400, detail="Invalid date (expected YYYY-MM-DD)")
    return _build_day(db, user, d, today=d)


@router.get("/day/{date_str}", response_model=TodayOut)
async def day(
    date_str: str,
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> TodayOut:
    try:
        d = _parse(date_str)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid date (expected YYYY-MM-DD)")
    return _build_day(db, user, d)


@router.post("/delay", response_model=TodayOut)
async def delay_session(
    body: DelayIn,
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> TodayOut:
    try:
        d = _parse(body.session_date)
        today = _parse(body.today) if body.today else today_for(user)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid date (expected YYYY-MM-DD)")
    routine = get_current_routine(db, user.user_id)
    existing = _find_log_for_date(db, user.user_id, body.session_date)
    has_log = existing is not None and existing.status is not None
    readiness = existing.readiness if existing else None
    try:
        delay = delays.create_delay(
            db, user.user_id, d, routine, readiness, today=today, has_log=has_log
        )
    except delays.DelayNotAllowed as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    outbox.enqueue(db, user, "session_delayed", outbox.session_delayed_payload(delay))
    db.commit()
    return _build_day(db, user, d, today=today)


@router.delete("/delay/{delay_id}", response_model=TodayOut)
async def undo_delay(
    delay_id: str,
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> TodayOut:
    try:
        delay = delays.revert_delay(db, user.user_id, delay_id)
    except delays.DelayNotFound:
        raise HTTPException(status_code=404, detail="Delay not found")
    from_d = _parse(delay.from_date)
    outbox.enqueue(db, user, "session_delay_reverted", outbox.session_delay_reverted_payload(delay))
    db.commit()
    return _build_day(db, user, from_d)


@router.post("/readiness", response_model=TodayOut)
async def set_readiness(
    body: ReadinessIn,
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> TodayOut:
    d = _parse(body.session_date) if body.session_date else today_for(user)
    date_str = d.isoformat()
    dow = day_of_week_for(d)
    routine = get_current_routine(db, user.user_id)

    logentry = _find_log_for_date(db, user.user_id, date_str)
    if logentry is None:
        logentry = SessionLog(
            user_id=user.user_id,
            session_date=date_str,
            day_of_week=dow,
            session_type=derive_session(routine, dow).session_type,
        )
        db.add(logentry)
    logentry.readiness = body.readiness
    if body.readiness == "joint_pain":
        logentry.swap_reason = "joint_pain"
    db.commit()

    session = derive_session(routine, dow, body.readiness)
    return TodayOut(
        session_date=date_str,
        session=session,
        log=SessionLogOut.model_validate(logentry) if logentry.status else None,
        readiness_answered=True,
        streak=_current_streak(db, user),
        **_activity_fields(db, user, date_str, session, logentry.status is not None),
    )


@router.post("/day-context", response_model=TodayOut)
async def set_day_context(
    body: DayContextIn,
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> TodayOut:
    """Mark a day as normal / office day (reversible). Persists on the day's log
    and re-derives — an office day swaps a real workout for its fallback."""
    d = _parse(body.session_date) if body.session_date else today_for(user)
    date_str = d.isoformat()
    dow = day_of_week_for(d)
    routine = get_current_routine(db, user.user_id)

    logentry = _find_log_for_date(db, user.user_id, date_str)
    if logentry is None:
        logentry = SessionLog(
            user_id=user.user_id,
            session_date=date_str,
            day_of_week=dow,
            session_type=derive_session(routine, dow).session_type,
        )
        db.add(logentry)
    logentry.day_context = body.day_context
    db.commit()
    return _build_day(db, user, d, today=d)


def _parse(date_str: str):
    from datetime import date

    return date.fromisoformat(date_str)


@router.post("/log", response_model=LogSaveResult)
async def create_log(
    body: LogCreateIn,
    user: User = Depends(acting_user),
    db: Session = Depends(get_db),
) -> LogSaveResult:
    try:
        d = _parse(body.session_date) if body.session_date else today_for(user)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid date (expected YYYY-MM-DD)")
    date_str = d.isoformat()
    dow = day_of_week_for(d)
    routine = get_current_routine(db, user.user_id)
    version = routine.version if routine else None
    derived = derive_session(routine, dow)

    logentry = _find_log_for_date(db, user.user_id, date_str)
    if logentry is None:
        logentry = SessionLog(user_id=user.user_id, session_date=date_str, day_of_week=dow)
        db.add(logentry)
        logentry.logged_at = utcnow()

    logentry.session_type = body.session_type or (logentry.session_type or derived.session_type)
    logentry.label = body.label or logentry.label or derived.label
    logentry.duration_minutes = body.duration_minutes
    logentry.rounds_completed = body.rounds_completed
    logentry.rating = body.rating
    logentry.notes = body.notes
    if body.swap_reason:
        logentry.swap_reason = body.swap_reason

    # Variant (server-inferred): joint_pain swap > office-day fallback > primary.
    if logentry.swap_reason == "joint_pain":
        logentry.variant = "swapped"
    elif (logentry.day_context or "normal") == "office_day":
        logentry.variant = "fallback"
    else:
        logentry.variant = "primary"

    # A completed fallback counts as a partial — constrained adherence, not a miss.
    status = body.status
    if logentry.variant == "fallback" and status == "completed":
        status = "partial"
    logentry.status = status

    # HealthKit link. A re-save that omits these keeps an existing link, so
    # editing notes on a linked log doesn't silently drop its heart-rate data.
    if body.health_metrics is not None:
        logentry.health_metrics = body.health_metrics.model_dump()
    if body.healthkit_workout_id is not None:
        logentry.healthkit_workout_id = body.healthkit_workout_id
    if body.source is not None:
        logentry.source = body.source
    elif not logentry.source:
        logentry.source = "manual"
    logentry.routine_version = version
    db.flush()

    # Outbox: workout_logged always; milestone if a threshold was reached.
    outbox.enqueue(db, user, "workout_logged", outbox.workout_logged_payload(logentry))
    db.commit()

    streak = _current_streak(db, user)
    hit = streaks.milestone_hit(streak)
    if hit is not None:
        outbox.enqueue(db, user, "milestone", outbox.milestone_payload(hit, logentry))
        db.commit()

    db.refresh(logentry)
    return LogSaveResult(
        log=SessionLogOut.model_validate(logentry),
        streak=streak,
        milestone_hit=hit,
    )


@router.patch("/{log_id}", response_model=SessionLogOut)
async def patch_log(
    log_id: str,
    body: LogPatchIn,
    user: User = Depends(acting_user),
    db: Session = Depends(get_db),
) -> SessionLogOut:
    logentry = db.get(SessionLog, log_id)
    if logentry is None or logentry.user_id != user.user_id:
        raise HTTPException(status_code=404, detail="Log not found")
    # Past entries are always editable — there is no time-based edit window.
    data = body.model_dump(exclude_unset=True)
    for key, value in data.items():
        setattr(logentry, key, value)
    db.flush()
    # Same kind as a fresh log: consumers upsert by log_id (ASC-63).
    outbox.enqueue(db, user, "workout_logged", outbox.workout_logged_payload(logentry))
    db.commit()
    db.refresh(logentry)
    return SessionLogOut.model_validate(logentry)


@router.get("", response_model=list[SessionLogOut])
async def list_logs(
    user: User = Depends(acting_user),
    db: Session = Depends(get_db),
    session_type: str | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
) -> list[SessionLogOut]:
    stmt = (
        select(SessionLog)
        .where(SessionLog.user_id == user.user_id)
        .order_by(SessionLog.session_date.desc())
    )
    if session_type:
        stmt = stmt.where(SessionLog.session_type == session_type)
    stmt = stmt.limit(limit).offset(offset)
    rows = db.execute(stmt).scalars().all()
    return [SessionLogOut.model_validate(r) for r in rows]
