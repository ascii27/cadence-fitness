"""Adherence endpoint: current/longest streak + weekly summary."""
from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..auth import require_user
from ..db import get_db
from ..models import SessionLog, User
from ..schemas import AdherenceOut, WeeklySummary
from ..services import activity, delays, streaks
from ..services.derive import get_current_routine
from ..services.users import today_for

router = APIRouter(prefix="/api/adherence", tags=["adherence"])


@router.get("", response_model=AdherenceOut)
async def adherence(user: User = Depends(require_user), db: Session = Depends(get_db)) -> AdherenceOut:
    routine = get_current_routine(db, user.user_id)
    logs = db.execute(select(SessionLog).where(SessionLog.user_id == user.user_id)).scalars().all()
    planned = streaks.planned_days(routine)
    # Health activity credits unlogged planned days (ASC-73).
    statuses = streaks.with_activity_credit(streaks.status_by_date(logs), activity.credited_dates(db, user))
    today = today_for(user)
    excused = delays.excused_dates(db, user.user_id)
    extra_planned = delays.extra_planned_dates(db, user.user_id)

    current = streaks.compute_current_streak(
        planned, statuses, today, excused=excused, extra_planned=extra_planned
    )
    start = min((streaks.parse(d) for d in statuses), default=today)
    longest = streaks.compute_longest_streak(
        planned, statuses, start, today, excused=excused, extra_planned=extra_planned
    )
    weeks = [
        WeeklySummary(**w)
        for w in streaks.weekly_summary(
            planned, statuses, today, excused=excused, extra_planned=extra_planned
        )
    ]
    return AdherenceOut(current_streak=current, longest_streak=longest, weeks=weeks)
