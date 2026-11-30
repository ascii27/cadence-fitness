"""The signed-in user's profile and first-run onboarding."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from ..auth import require_user
from ..db import get_db
from ..models import Goals, User, utcnow
from ..schemas import OnboardingIn, ProfilePatchIn, UserOut
from ..services.users import get_goals, valid_timezone

router = APIRouter(prefix="/api/me", tags=["me"])

_CLEARABLE = {"display_name", "height_cm", "birth_date", "sex", "goal_weight_kg"}


def _check_tz(tz: str | None) -> None:
    if tz is not None and not valid_timezone(tz):
        raise HTTPException(status_code=422, detail=f"Unknown timezone: {tz}")


@router.get("/profile", response_model=UserOut)
async def get_profile(user: User = Depends(require_user)) -> UserOut:
    return UserOut.from_user(user)


@router.patch("/profile", response_model=UserOut)
async def patch_profile(
    body: ProfilePatchIn,
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> UserOut:
    data = body.model_dump(exclude_unset=True)
    _check_tz(data.get("timezone"))
    for key, value in data.items():
        if value is None and key not in _CLEARABLE:
            continue  # units/timezone can't be cleared
        setattr(user, key, value.strip() if isinstance(value, str) and key == "display_name" else value)
    db.commit()
    db.refresh(user)
    return UserOut.from_user(user)


@router.post("/onboarding", response_model=UserOut)
async def onboarding(
    body: OnboardingIn,
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> UserOut:
    """Save the first-run answers: profile, goals and constraints.

    Constraints merge into the user's existing constraint object so keys Eva
    (or the seed) wrote survive. The routine is not changed: non-coached users
    run the seed routine; Eva reads these answers via the API.
    """
    _check_tz(body.timezone)
    user.display_name = body.display_name.strip()
    user.units_weight = body.units_weight
    user.units_distance = body.units_distance
    if body.timezone:
        user.timezone = body.timezone

    goals = get_goals(db, user.user_id)
    if goals is None:
        goals = Goals(user_id=user.user_id, goals=[], constraints={})
        db.add(goals)
    goals.goals = list(body.goals)
    goals.constraints = {**(goals.constraints or {}), **body.constraints.model_dump()}
    goals.updated_by = "user"
    goals.updated_at = utcnow()

    if user.onboarded_at is None:
        user.onboarded_at = utcnow()
    db.commit()
    db.refresh(user)
    return UserOut.from_user(user)
