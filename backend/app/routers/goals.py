"""Goals endpoints: GET (user) + PATCH (Eva on a coached user, or a user on their own)."""
from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Request
from fastapi.exceptions import RequestValidationError
from pydantic import ValidationError
from sqlalchemy.orm import Session

from ..auth import _bearer, _is_eva, eva_target_user, require_user
from ..config import Settings, get_settings
from ..db import get_db
from ..models import Goals, User, utcnow
from ..schemas import GoalsOut, GoalsPatchIn, GoalsUserPatchIn
from ..services.users import get_goals

router = APIRouter(prefix="/api/goals", tags=["goals"])


def _out(goals: Goals) -> GoalsOut:
    return GoalsOut(
        goals=goals.goals,
        constraints=goals.constraints,
        updated_at=goals.updated_at,
        updated_by=goals.updated_by,
    )


def _get_or_create(db: Session, user_id: str) -> Goals:
    goals = get_goals(db, user_id)
    if goals is None:
        goals = Goals(user_id=user_id, goals=[], constraints={})
        db.add(goals)
    return goals


@router.get("", response_model=GoalsOut)
async def get_goals_route(user: User = Depends(require_user), db: Session = Depends(get_db)) -> GoalsOut:
    return _out(_get_or_create_committed(db, user.user_id))


def _get_or_create_committed(db: Session, user_id: str) -> Goals:
    goals = get_goals(db, user_id)
    if goals is None:
        goals = _get_or_create(db, user_id)
        db.commit()
        db.refresh(goals)
    return goals


@router.patch("", response_model=GoalsOut)
@router.patch("/", response_model=GoalsOut)
async def patch_goals(
    request: Request,
    body: dict,
    user_id: str | None = Query(default=None),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> GoalsOut:
    """Eva (bearer key): replaces goals/constraints on the target user (default
    the owner) — unchanged from single-user. A signed-in user: edits their own
    goals; constraints are merged so keys Eva wrote are preserved."""
    if _is_eva(_bearer(request), settings):
        target = eva_target_user(True, user_id, db)
        try:
            patch = GoalsPatchIn.model_validate(body)
        except ValidationError as exc:
            raise RequestValidationError(exc.errors())
        goals = _get_or_create(db, target.user_id)
        if patch.goals is not None:
            goals.goals = patch.goals
        if patch.constraints is not None:
            goals.constraints = patch.constraints
        goals.updated_by = "eva"
    else:
        user = require_user(request, db, settings)
        try:
            patch = GoalsUserPatchIn.model_validate(body)
        except ValidationError as exc:
            raise RequestValidationError(exc.errors())
        goals = _get_or_create(db, user.user_id)
        if patch.goals is not None:
            goals.goals = patch.goals
        if patch.constraints is not None:
            goals.constraints = {**(goals.constraints or {}), **patch.constraints}
        goals.updated_by = "user"
    goals.updated_at = utcnow()
    db.commit()
    db.refresh(goals)
    return _out(goals)
