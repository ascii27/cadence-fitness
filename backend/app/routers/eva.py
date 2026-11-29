"""Eva feed: `GET /api/eva/changes`, polled by hermes every 15 minutes (ASC-74).

The outbox is the event log: each row is written in the same transaction as the
user action, carries a `seq` that only goes up, and is never deleted. hermes
pages through it with `after=<seq>` and saves `next` once it has handled a batch.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..auth import require_eva
from ..db import get_db
from ..models import OutboxEvent, User, utcnow

router = APIRouter(prefix="/api/eva", tags=["eva"], dependencies=[Depends(require_eva)])

MAX_LIMIT = 200
# Only rows older than this are served — the same rule in every app's feed, so a
# row committed late (out of seq order) can't be stepped past by the cursor.
SETTLE_SECONDS = 60


class ChangeItem(BaseModel):
    seq: int
    kind: str
    occurred_at: str
    data: dict


class ChangesOut(BaseModel):
    items: list[ChangeItem]
    next: int
    more: bool


def _iso_utc(dt: datetime | None) -> str:
    dt = (dt or utcnow()).replace(tzinfo=timezone.utc)
    return dt.isoformat().replace("+00:00", "Z")


@router.get("/changes", response_model=ChangesOut)
async def changes(
    after: int = Query(default=0, ge=0, description="Return events with seq greater than this"),
    limit: int = Query(default=MAX_LIMIT, ge=1, description=f"Page size, capped at {MAX_LIMIT}"),
    db: Session = Depends(get_db),
) -> ChangesOut:
    limit = min(limit, MAX_LIMIT)
    cutoff = utcnow() - timedelta(seconds=SETTLE_SECONDS)
    rows = db.execute(
        select(OutboxEvent)
        .join(User, User.user_id == OutboxEvent.user_id)
        .where(
            OutboxEvent.seq > after,
            OutboxEvent.created_at <= cutoff,
            User.eva_coached.is_(True),  # also gated at enqueue; re-checked in case coaching was turned off
        )
        .order_by(OutboxEvent.seq)
        .limit(limit + 1)
    ).scalars().all()
    more = len(rows) > limit
    rows = rows[:limit]
    items = [
        ChangeItem(seq=r.seq, kind=r.event_type, occurred_at=_iso_utc(r.created_at), data=r.payload or {})
        for r in rows
    ]
    return ChangesOut(items=items, next=rows[-1].seq if rows else after, more=more)
