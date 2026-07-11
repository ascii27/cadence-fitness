"""SQLAlchemy ORM models for Cadence Phase 1."""
from __future__ import annotations

import uuid
from datetime import datetime, timezone

from sqlalchemy import Boolean, DateTime, Float, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.types import JSON

from .db import Base


def _uuid() -> str:
    return str(uuid.uuid4())


def utcnow() -> datetime:
    # Naive UTC: SQLite does not persist tzinfo, so we keep all timestamps naive
    # to avoid aware/naive comparison errors.
    return datetime.now(timezone.utc).replace(tzinfo=None)


class Routine(Base):
    __tablename__ = "routines"

    routine_id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    source: Mapped[str] = mapped_column(String, nullable=False)  # eva | seed
    reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    days: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    is_current: Mapped[bool] = mapped_column(Boolean, default=False, index=True)
    # Set when an Eva update is applied; cleared once the user acknowledges (Keep).
    eva_applied_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    acknowledged: Mapped[bool] = mapped_column(Boolean, default=True)


class Goals(Base):
    __tablename__ = "goals"

    # Single-row table.
    id: Mapped[int] = mapped_column(Integer, primary_key=True, default=1)
    goals: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    constraints: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_by: Mapped[str] = mapped_column(String, default="seed")  # eva | user | seed


class SessionLog(Base):
    __tablename__ = "session_logs"

    log_id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    logged_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    session_date: Mapped[str] = mapped_column(String, nullable=False, index=True)  # YYYY-MM-DD
    day_of_week: Mapped[str] = mapped_column(String, nullable=False)
    session_type: Mapped[str] = mapped_column(String, nullable=False)  # run|strength|mobility|rest
    label: Mapped[str | None] = mapped_column(String, nullable=True)
    status: Mapped[str | None] = mapped_column(String, nullable=True)  # completed|partial|missed|swapped
    swap_reason: Mapped[str | None] = mapped_column(String, nullable=True)  # joint_pain|office_day|tired|null
    readiness: Mapped[str | None] = mapped_column(String, nullable=True)  # great|tired|joint_pain|null
    day_context: Mapped[str] = mapped_column(String, default="normal")  # normal|office_day
    variant: Mapped[str | None] = mapped_column(String, nullable=True)  # primary|fallback|swapped
    duration_minutes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    rounds_completed: Mapped[int | None] = mapped_column(Integer, nullable=True)
    rating: Mapped[int | None] = mapped_column(Integer, nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    source: Mapped[str] = mapped_column(String, default="manual")  # manual | healthkit
    health_metrics: Mapped[dict] = mapped_column(JSON, default=dict)
    routine_version: Mapped[int | None] = mapped_column(Integer, nullable=True)


class SessionDelay(Base):
    __tablename__ = "session_delays"

    delay_id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    from_date: Mapped[str] = mapped_column(String, nullable=False, index=True)  # YYYY-MM-DD
    to_date: Mapped[str] = mapped_column(String, nullable=False, index=True)
    # Snapshot of the moved session (for payloads/history); live display re-derives.
    session_type: Mapped[str] = mapped_column(String, nullable=False)
    label: Mapped[str | None] = mapped_column(String, nullable=True)
    # Snapshot of what the target day lost.
    negated_type: Mapped[str | None] = mapped_column(String, nullable=True)
    negated_label: Mapped[str | None] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    reverted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    routine_version: Mapped[int | None] = mapped_column(Integer, nullable=True)


class HealthEntry(Base):
    """One day's health vitals: weight, blood pressure, sleep. One row per date.

    Separate from SessionLog because vitals are logged every day (including rest
    days, when no session log exists). All metric fields are nullable so a day
    with only a weigh-in is valid.
    """

    __tablename__ = "health_entries"

    entry_id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    entry_date: Mapped[str] = mapped_column(String, nullable=False, unique=True, index=True)  # YYYY-MM-DD
    weight_kg: Mapped[float | None] = mapped_column(Float, nullable=True)
    systolic: Mapped[int | None] = mapped_column(Integer, nullable=True)
    diastolic: Mapped[int | None] = mapped_column(Integer, nullable=True)
    pulse: Mapped[int | None] = mapped_column(Integer, nullable=True)
    sleep_minutes: Mapped[int | None] = mapped_column(Integer, nullable=True)  # total; UI splits into h+m
    sleep_quality: Mapped[int | None] = mapped_column(Integer, nullable=True)  # 1..5
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    source: Mapped[str] = mapped_column(String, default="manual")  # manual | healthkit
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)


class OutboxEvent(Base):
    __tablename__ = "outbox_events"

    outbox_id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    event_type: Mapped[str] = mapped_column(String, nullable=False)  # workout_logged|milestone|routine_reverted
    payload: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    status: Mapped[str] = mapped_column(String, default="pending", index=True)  # pending|sent|failed
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    next_attempt_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
