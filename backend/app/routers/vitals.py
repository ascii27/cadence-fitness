"""Vitals endpoints: per-day health entries (weight, blood pressure, sleep).

Namespaced under /api/vitals to avoid the /api/health healthcheck. The
user-facing tab is labelled "Health".

Reads and manual saves also take the Eva key (`?user_id=`, default the owner),
so Eva can log vitals from conversation (ASC-63). The Apple Health import is
the app's alone.
"""
from __future__ import annotations

from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from ..auth import acting_user, require_user
from ..db import get_db
from ..models import User
from ..schemas import HealthEntryIn, HealthEntryOut, VitalsImportIn, VitalsImportOut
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
    user: User = Depends(acting_user),
    db: Session = Depends(get_db),
    limit: int = Query(default=14, ge=1, le=200),
) -> list[HealthEntryOut]:
    return [HealthEntryOut.model_validate(e) for e in vitals.recent_entries(db, user.user_id, limit)]


@router.post("/import", response_model=VitalsImportOut)
async def import_entries(
    body: VitalsImportIn,
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> VitalsImportOut:
    """Merge Apple Health vitals. Manual values are never overwritten."""
    updated: list[str] = []
    touched = []
    for item in body.entries:
        iso = _parse(item.entry_date)
        entry, changed = vitals.import_entry(db, user.user_id, iso, item.model_dump())
        if entry is not None and changed:
            updated.append(iso)
            touched.append(entry)
            outbox.enqueue(db, user, "health_logged", outbox.health_logged_payload(entry))
    db.commit()
    return VitalsImportOut(
        updated=updated,
        entries=[HealthEntryOut.model_validate(e) for e in touched],
    )


@router.get("/{entry_date}", response_model=HealthEntryOut | None)
async def get_entry(
    entry_date: str,
    user: User = Depends(acting_user),
    db: Session = Depends(get_db),
) -> HealthEntryOut | None:
    iso = _parse(entry_date)
    entry = vitals.get_entry(db, user.user_id, iso)
    return HealthEntryOut.model_validate(entry) if entry else None


@router.put("/{entry_date}", response_model=HealthEntryOut)
async def save_entry(
    entry_date: str,
    body: HealthEntryIn,
    user: User = Depends(acting_user),
    db: Session = Depends(get_db),
) -> HealthEntryOut:
    iso = _parse(entry_date)
    entry = vitals.upsert_entry(db, user.user_id, iso, body.model_dump(exclude_unset=True))
    outbox.enqueue(db, user, "health_logged", outbox.health_logged_payload(entry))
    db.commit()
    db.refresh(entry)
    return HealthEntryOut.model_validate(entry)
