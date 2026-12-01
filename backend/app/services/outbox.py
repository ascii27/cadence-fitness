"""Event log for Eva: payload builders and `enqueue`.

Events are written to `outbox_events` in the same transaction as the action that
produced them. Nothing is pushed anywhere: hermes pulls them from
`GET /api/eva/changes` (see `routers/eva.py`).
"""
from __future__ import annotations

from datetime import date

from sqlalchemy.orm import Session

from ..models import OutboxEvent, SessionLog, utcnow


# ---- Payload builders ----
def workout_logged_payload(logentry: SessionLog) -> dict:
    return {
        "log_id": logentry.log_id,
        "session_type": logentry.session_type,
        "status": logentry.status,
        "session_date": logentry.session_date,
        "day_of_week": logentry.day_of_week,
        "label": logentry.label,
        "duration_minutes": logentry.duration_minutes,
        "rounds_completed": logentry.rounds_completed,
        "rating": logentry.rating,
        "readiness": logentry.readiness,
        "swap_reason": logentry.swap_reason,
        "day_context": logentry.day_context,
        "variant": logentry.variant,
        "routine_version": logentry.routine_version,
        "source": logentry.source or "manual",
        "health_metrics": logentry.health_metrics or {
            "avg_hr_bpm": None,
            "max_hr_bpm": None,
            "active_energy_kcal": None,
            "hrv_ms": None,
        },
    }


def milestone_payload(streak_days: int, logentry: SessionLog) -> dict:
    return {
        "milestone_type": "streak",
        "streak_days": streak_days,
        "session_date": logentry.session_date,
        "log_id": logentry.log_id,
    }


def _dow(iso_date: str) -> str:
    return date.fromisoformat(iso_date).strftime("%A").lower()


def session_delayed_payload(delay) -> dict:
    return {
        "delay_id": delay.delay_id,
        "from_date": delay.from_date,
        "to_date": delay.to_date,
        "from_day_of_week": _dow(delay.from_date),
        "to_day_of_week": _dow(delay.to_date),
        "moved_session_type": delay.session_type,
        "moved_label": delay.label,
        "negated_session_type": delay.negated_type,
        "negated_label": delay.negated_label,
        "routine_version": delay.routine_version,
    }


def session_delay_reverted_payload(delay) -> dict:
    return {
        "delay_id": delay.delay_id,
        "from_date": delay.from_date,
        "to_date": delay.to_date,
        "reverted_at": (delay.reverted_at or utcnow()).isoformat(),
    }


def health_logged_payload(entry) -> dict:
    return {
        "entry_date": entry.entry_date,
        "weight_kg": entry.weight_kg,
        "systolic": entry.systolic,
        "diastolic": entry.diastolic,
        "pulse": entry.pulse,
        "sleep_minutes": entry.sleep_minutes,
        "sleep_quality": entry.sleep_quality,
        "source": entry.source,
    }


def _iso(dt) -> str | None:
    return dt.isoformat() if dt is not None else None


def food_logged_payload(entry) -> dict:
    """A food log entry as it now stands (create or edit). Natural key: `entry_id`."""
    return {
        "entry_id": entry.id,
        "local_date": entry.local_date,
        "logged_at": _iso(entry.logged_at),
        "meal": entry.meal,
        "name": entry.name,
        "quantity": entry.quantity,
        "unit_type": entry.unit_type,
        "serving_description": entry.serving_description,
        "calories": entry.calories,
        "protein_g": entry.protein_g,
        "carbs_g": entry.carbs_g,
        "fat_g": entry.fat_g,
        "sugar_g": entry.sugar_g,
        "fiber_g": entry.fiber_g,
        "sodium_mg": entry.sodium_mg,
        "source": entry.source,
        "confidence": entry.confidence,
        "dismissed": entry.dismissed_at is not None,
        "notes": entry.notes,
        "planned_meal_id": entry.planned_meal_id,
    }


def food_deleted_payload(entry) -> dict:
    return {
        "entry_id": entry.id,
        "local_date": entry.local_date,
        "deleted_at": _iso(entry.deleted_at),
    }


def routine_reverted_payload(from_version: int, to_version: int) -> dict:
    return {
        "from_version": from_version,
        "to_version": to_version,
        "reverted_at": utcnow().isoformat(),
    }


# ---- Enqueue ----
def enqueue(db: Session, user, event_type: str, payload: dict) -> OutboxEvent | None:
    """Record an event in the Eva feed — only for Eva-coached users.

    Non-coached users' data never leaves Cadence. The user's id rides inside
    the (permissive) `data` object so Eva can tell accounts apart.
    """
    if user is None or not user.eva_coached:
        return None
    event = OutboxEvent(
        user_id=user.user_id,
        event_type=event_type,
        payload={**payload, "user_id": user.user_id},
    )
    db.add(event)
    db.flush()
    return event
