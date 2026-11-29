"""Server-side admin commands (there is no admin UI).

    uv run python -m app.cli list-users
    uv run python -m app.cli set-coached <user_id> on|off
    uv run python -m app.cli claim-owner <user_id>

`claim-owner` is for when the owner signed in with "Hide My Email", so the
OWNER_EMAIL match failed and a fresh user was created: it moves that user's
Apple identity onto the owner record (keeping all of the owner's history) and
deletes the fresh user, which must not have logged anything yet.
"""
from __future__ import annotations

import argparse
import sys

from sqlalchemy import delete, func, select

from .db import SessionLocal, migrate
from .models import ActivityDay, ApiToken, HealthMetric, Goals, HealthEntry, OutboxEvent, Routine, SessionDelay, SessionLog, User
from .services.users import ensure_owner, get_owner


def _list_users(db) -> int:
    rows = db.execute(select(User).order_by(User.created_at)).scalars().all()
    for u in rows:
        logs = db.execute(select(func.count()).where(SessionLog.user_id == u.user_id)).scalar()
        flags = ",".join(
            f for f, on in (("owner", u.is_owner), ("coached", u.eva_coached),
                            ("onboarded", u.onboarded_at is not None), ("apple", bool(u.apple_sub))) if on
        )
        print(f"{u.user_id}  {u.email or '-':32}  {u.display_name or '-':20}  logs={logs:<4} [{flags}]")
    return 0


def _set_coached(db, user_id: str, value: str) -> int:
    user = db.get(User, user_id)
    if user is None:
        print(f"No user {user_id}", file=sys.stderr)
        return 1
    user.eva_coached = value.lower() in {"on", "true", "1", "yes"}
    db.commit()
    print(f"{user_id} eva_coached={user.eva_coached}")
    return 0


def claim_owner(db, user_id: str) -> None:
    """Move `user_id`'s Apple identity to the owner and delete `user_id`."""
    owner = get_owner(db) or ensure_owner(db)
    other = db.get(User, user_id)
    if other is None:
        raise ValueError(f"No user {user_id}")
    if other.user_id == owner.user_id:
        raise ValueError("That user is already the owner")
    logged = db.execute(select(func.count()).where(SessionLog.user_id == user_id)).scalar()
    vitals_n = db.execute(select(func.count()).where(HealthEntry.user_id == user_id)).scalar()
    if logged or vitals_n:
        raise ValueError("That user already has logs or vitals; refusing to delete it")
    sub = other.apple_sub
    # Activity and metrics are re-imported from Apple Health, so they are safe to drop.
    for model in (ApiToken, Routine, SessionDelay, OutboxEvent, Goals, ActivityDay, HealthMetric):
        db.execute(delete(model).where(model.user_id == user_id))
    db.delete(other)
    db.flush()
    owner.apple_sub = sub
    if not owner.display_name:
        owner.display_name = other.display_name
    db.commit()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m app.cli")
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("list-users")
    p = sub.add_parser("set-coached")
    p.add_argument("user_id")
    p.add_argument("value", choices=["on", "off"])
    p = sub.add_parser("claim-owner")
    p.add_argument("user_id")
    args = parser.parse_args(argv)

    migrate()
    db = SessionLocal()
    try:
        ensure_owner(db)
        if args.cmd == "list-users":
            return _list_users(db)
        if args.cmd == "set-coached":
            return _set_coached(db, args.user_id, args.value)
        if args.cmd == "claim-owner":
            try:
                claim_owner(db, args.user_id)
            except ValueError as exc:
                print(str(exc), file=sys.stderr)
                return 1
            print("Owner record now signs in with that Apple ID. The app must sign in again.")
            return 0
    finally:
        db.close()
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
