"""Users: owner migration, creation (with seed data), timezone-aware today."""
from __future__ import annotations

import logging
from datetime import date, datetime
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from ..config import get_settings
from ..models import Goals, HealthEntry, OutboxEvent, Routine, SessionDelay, SessionLog, User, utcnow
from .seed import SEED_CONSTRAINTS, SEED_DAYS, SEED_GOALS

log = logging.getLogger("cadence.users")

# Tables whose rows belong to a user. Goals is handled separately (one per user).
_OWNED = (Routine, SessionLog, SessionDelay, HealthEntry, OutboxEvent)


def get_owner(db: Session) -> User | None:
    return db.execute(select(User).where(User.is_owner.is_(True))).scalars().first()


def ensure_owner(db: Session) -> User:
    """Make sure the owner user exists and owns every ownerless row. Idempotent.

    The owner is the single-user deployment's account (Michael): Eva-coached,
    already onboarded, and Eva's default target. Runs at every startup; after
    the first run it only finds the owner and updates nothing.
    """
    settings = get_settings()
    owner_email = settings.owner_email.strip().lower() or None
    owner = get_owner(db)
    if owner is None:
        owner = User(
            email=owner_email,
            is_owner=True,
            eva_coached=True,
            onboarded_at=utcnow(),
        )
        db.add(owner)
        db.flush()
        log.info("Created owner user %s", owner.user_id)
    elif owner.email is None and owner_email:
        owner.email = owner_email

    moved = 0
    for model in _OWNED:
        res = db.execute(update(model).where(model.user_id.is_(None)).values(user_id=owner.user_id))
        moved += res.rowcount or 0
    # Legacy single-row goals (id=1) → owner, unless the owner already has goals.
    has_goals = db.execute(select(Goals.id).where(Goals.user_id == owner.user_id)).first()
    if not has_goals:
        legacy = db.execute(select(Goals).where(Goals.user_id.is_(None))).scalars().first()
        if legacy is not None:
            legacy.user_id = owner.user_id
            moved += 1
    if moved:
        log.info("Assigned %d ownerless row(s) to owner %s", moved, owner.user_id)
    db.flush()
    seed_user(db, owner)
    db.commit()
    return owner


def seed_user(db: Session, user: User) -> None:
    """Give a user the seed routine (v1) and default goals if they have none."""
    has_routine = db.execute(
        select(Routine.routine_id).where(Routine.user_id == user.user_id).limit(1)
    ).first()
    if not has_routine:
        db.add(
            Routine(
                user_id=user.user_id,
                version=1,
                source="seed",
                reason="Initial seed routine",
                days=SEED_DAYS,
                is_current=True,
                acknowledged=True,
            )
        )
    has_goals = db.execute(select(Goals.id).where(Goals.user_id == user.user_id)).first()
    if not has_goals:
        db.add(
            Goals(
                user_id=user.user_id,
                goals=list(SEED_GOALS),
                constraints=dict(SEED_CONSTRAINTS),
                updated_by="seed",
            )
        )
    db.flush()


def create_user(
    db: Session,
    *,
    apple_sub: str | None = None,
    email: str | None = None,
    display_name: str | None = None,
) -> User:
    """Create a (non-coached, not-yet-onboarded) user with seed data. Commits."""
    user = User(apple_sub=apple_sub, email=email, display_name=display_name)
    db.add(user)
    db.flush()
    seed_user(db, user)
    db.commit()
    log.info("Created user %s", user.user_id)
    return user


def get_goals(db: Session, user_id: str) -> Goals | None:
    return db.execute(select(Goals).where(Goals.user_id == user_id)).scalars().first()


def today_for(user: User | None) -> date:
    """Today's calendar date in the user's timezone (server-local if unknown)."""
    tz = getattr(user, "timezone", None)
    if tz:
        try:
            return datetime.now(ZoneInfo(tz)).date()
        except (ZoneInfoNotFoundError, ValueError):
            pass
    return datetime.now().date()


def valid_timezone(tz: str) -> bool:
    try:
        ZoneInfo(tz)
        return True
    except (ZoneInfoNotFoundError, ValueError):
        return False
