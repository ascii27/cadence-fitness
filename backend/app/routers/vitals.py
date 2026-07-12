"""Vitals endpoints: per-day health entries (weight, blood pressure, sleep).

Namespaced under /api/vitals to avoid the /api/health healthcheck. The
user-facing tab is labelled "Health".
"""
from __future__ import annotations

from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from ..auth import require_user
from ..db import get_db
from ..schemas import HealthEntryIn, HealthEntryOut
from ..services import outbox, vitals

router = APIRouter(prefix="/api/vitals", tags=["vitals"])


def _parse(date_str: str) -> str:
    """Validate a YYYY-MM-DD string, returning it normalized."""
    try:
        return date.fromisoformat(date_str).isoformat()
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid date (expected YYYY-MM-DD)")


@router.get("", response_model=list[HealthEntryOut])
async def list_entries(
    _: str = Depends(require_user),
    db: Session = Depends(get_db),
    limit: int = Query(default=14, ge=1, le=200),
) -> list[HealthEntryOut]:
    return [HealthEntryOut.model_validate(e) for e in vitals.recent_entries(db, limit)]


@router.get("/{entry_date}", response_model=HealthEntryOut | None)
async def get_entry(
    entry_date: str,
    _: str = Depends(require_user),
    db: Session = Depends(get_db),
) -> HealthEntryOut | None:
    iso = _parse(entry_date)
    entry = vitals.get_entry(db, iso)
    return HealthEntryOut.model_validate(entry) if entry else None


@router.put("/{entry_date}", response_model=HealthEntryOut)
async def save_entry(
    entry_date: str,
    body: HealthEntryIn,
    _: str = Depends(require_user),
    db: Session = Depends(get_db),
) -> HealthEntryOut:
    iso = _parse(entry_date)
    entry = vitals.upsert_entry(db, iso, body.model_dump(exclude_unset=True))
    outbox.enqueue(db, "health_logged", outbox.health_logged_payload(entry))
    db.commit()
    db.refresh(entry)
    return HealthEntryOut.model_validate(entry)
