"""Health metrics endpoints: every daily Apple Health reading the app imports.

Nothing here is sent to Jester/Eva.
"""
from __future__ import annotations

from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from ..auth import require_user
from ..db import get_db
from ..models import User
from ..schemas import MetricPointOut, MetricsDayOut, MetricsImportIn, MetricsImportOut
from ..services import metrics

router = APIRouter(prefix="/api/health-metrics", tags=["health-metrics"])


def _parse(date_str: str) -> str:
    try:
        return date.fromisoformat(date_str).isoformat()
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid date (expected YYYY-MM-DD)")


@router.post("/import", response_model=MetricsImportOut)
async def import_days(
    body: MetricsImportIn,
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> MetricsImportOut:
    updated: list[str] = []
    for item in body.days:
        iso = _parse(item.metric_date)
        data = {k: (v.model_dump() if v is not None else None) for k, v in item.metrics.items()}
        if metrics.import_day(db, user.user_id, iso, data):
            updated.append(iso)
    db.commit()
    return MetricsImportOut(updated=updated)


@router.get("", response_model=list[MetricPointOut])
async def list_points(
    start: str = Query(...),
    end: str = Query(...),
    metric: list[str] | None = Query(default=None),
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> list[MetricPointOut]:
    """Readings in [start, end], optionally only the given `metric` keys (repeatable)."""
    s, e = _parse(start), _parse(end)
    if (date.fromisoformat(e) - date.fromisoformat(s)).days > 800:
        raise HTTPException(status_code=400, detail="Range too long (max 800 days)")
    rows = metrics.series(db, user.user_id, s, e, metric)
    return [MetricPointOut(metric_date=r.metric_date, metric=r.metric, value=r.value, unit=r.unit) for r in rows]


@router.get("/{metric_date}", response_model=MetricsDayOut)
async def get_day(
    metric_date: str,
    user: User = Depends(require_user),
    db: Session = Depends(get_db),
) -> MetricsDayOut:
    iso = _parse(metric_date)
    return MetricsDayOut(metric_date=iso, metrics=metrics.day(db, user.user_id, iso))
