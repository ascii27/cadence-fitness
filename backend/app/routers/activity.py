"""Activity endpoints: daily Apple Health activity (ASC-73).

Coached or not, nothing here is sent to Jester/Eva.
"""
from __future__ import annotations

from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from ..auth import require_user
from ..db import get_db
from ..models import ActivityDay, User
from ..schemas import ActivityDayOut, ActivityImportIn, ActivityImportOut
from ..services import activity

router = APIRouter(prefix="/api/activity", tags=["activity"])


def _parse(date_str: str) -> str:
    try:
        return date.fromisoformat(date_str).isoformat()
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid date (expected YYYY-MM-DD)")


def _out(row: ActivityDay, goal: int) -> ActivityDayOut:
    return ActivityDayOut.model_validate(row).model_copy(update={"credit": activity.credit_for(row, goal)})


@router.post("/import", response_model=ActivityImportOut)
async def import_days(
    body: ActivityImportIn,
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> ActivityImportOut:
    """Replace each given day's activity with Apple Health's values."""
    updated: list[str] = []
    for item in body.days:
        iso = _parse(item.activity_date)
        _, changed = activity.import_day(db, user.user_id, iso, item.model_dump())
        if changed:
            updated.append(iso)
    db.commit()
    return ActivityImportOut(updated=updated)


@router.get("", response_model=list[ActivityDayOut])
async def list_days(
    start: str = Query(...),
    end: str = Query(...),
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> list[ActivityDayOut]:
    s, e = _parse(start), _parse(end)
    if (date.fromisoformat(e) - date.fromisoformat(s)).days > 400:
        raise HTTPException(status_code=400, detail="Range too long (max 400 days)")
    goal = activity.step_goal(user)
    return [_out(r, goal) for r in activity.days_between(db, user.user_id, s, e)]


@router.get("/{activity_date}", response_model=ActivityDayOut | None)
async def get_day(
    activity_date: str,
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> ActivityDayOut | None:
    row = activity.get_day(db, user.user_id, _parse(activity_date))
    return _out(row, activity.step_goal(user)) if row else None
