"""SQLAlchemy ORM models for Cadence (multi-user)."""
from __future__ import annotations

import uuid
from datetime import datetime, timezone

from sqlalchemy import Boolean, DateTime, Float, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.types import JSON

from .db import Base


def _uuid() -> str:
    return str(uuid.uuid4())


def utcnow() -> datetime:
    # Naive UTC: SQLite does not persist tzinfo, so we keep all timestamps naive
    # to avoid aware/naive comparison errors.
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _user_fk() -> Mapped[str | None]:
    # Nullable at the DB level so the startup migration can add the column to
    # existing tables; every new row is written with a user_id.
    return mapped_column(String, ForeignKey("users.user_id"), nullable=True, index=True)


class User(Base):
    __tablename__ = "users"

    user_id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    apple_sub: Mapped[str | None] = mapped_column(String, nullable=True, unique=True)
    email: Mapped[str | None] = mapped_column(String, nullable=True, index=True)
    display_name: Mapped[str | None] = mapped_column(String, nullable=True)
    units_weight: Mapped[str] = mapped_column(String, default="kg")  # kg | lb
    units_distance: Mapped[str] = mapped_column(String, default="km")  # km | mi
    timezone: Mapped[str | None] = mapped_column(String, nullable=True)  # IANA
    onboarded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    eva_coached: Mapped[bool] = mapped_column(Boolean, default=False)
    # The migrated single-user record (Michael). Eva's default target.
    is_owner: Mapped[bool] = mapped_column(Boolean, default=False)
    # Daily step goal; reaching it credits a planned day (ASC-73). 0 = off.
    step_goal: Mapped[int | None] = mapped_column(Integer, nullable=True, default=10000)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class ApiToken(Base):
    __tablename__ = "api_tokens"

    token_hash: Mapped[str] = mapped_column(String, primary_key=True)  # sha256 hex
    user_id: Mapped[str] = mapped_column(String, ForeignKey("users.user_id"), nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class Routine(Base):
    __tablename__ = "routines"

    routine_id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    user_id: Mapped[str | None] = _user_fk()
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

    # One row per user (the legacy single row is id=1, assigned to the owner).
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str | None] = mapped_column(
        String, ForeignKey("users.user_id"), nullable=True, unique=True, index=True
    )
    goals: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    constraints: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_by: Mapped[str] = mapped_column(String, default="seed")  # eva | user | seed


class SessionLog(Base):
    __tablename__ = "session_logs"

    log_id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    user_id: Mapped[str | None] = _user_fk()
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
    # UUID of the linked Apple Health workout (imported, or written by the app).
    healthkit_workout_id: Mapped[str | None] = mapped_column(String, nullable=True)
    routine_version: Mapped[int | None] = mapped_column(Integer, nullable=True)


class SessionDelay(Base):
    __tablename__ = "session_delays"

    delay_id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    user_id: Mapped[str | None] = _user_fk()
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
    __table_args__ = (UniqueConstraint("user_id", "entry_date", name="uq_health_entries_user_date"),)

    entry_id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    user_id: Mapped[str | None] = _user_fk()
    entry_date: Mapped[str] = mapped_column(String, nullable=False, index=True)  # YYYY-MM-DD
    weight_kg: Mapped[float | None] = mapped_column(Float, nullable=True)
    systolic: Mapped[int | None] = mapped_column(Integer, nullable=True)
    diastolic: Mapped[int | None] = mapped_column(Integer, nullable=True)
    pulse: Mapped[int | None] = mapped_column(Integer, nullable=True)
    sleep_minutes: Mapped[int | None] = mapped_column(Integer, nullable=True)  # total; UI splits into h+m
    sleep_quality: Mapped[int | None] = mapped_column(Integer, nullable=True)  # 1..5
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    source: Mapped[str] = mapped_column(String, default="manual")  # manual | healthkit
    # Per-field provenance, e.g. {"weight_kg": "healthkit", "systolic": "manual"}.
    # Fields absent here but set are treated as manual (pre-HealthKit rows).
    field_sources: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)


class ActivityDay(Base):
    """One day of Apple Health activity: totals plus workouts from other apps.

    Always imported (never typed), so each sync replaces the day's values.
    `workouts` lists Health workouts not written by Cadence, as
    {uuid, activity_type, name, start, duration_minutes, source_name, energy_kcal}.
    Never sent to Jester/Eva.
    """

    __tablename__ = "activity_days"
    __table_args__ = (UniqueConstraint("user_id", "activity_date", name="uq_activity_days_user_date"),)

    activity_id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    user_id: Mapped[str | None] = _user_fk()
    activity_date: Mapped[str] = mapped_column(String, nullable=False, index=True)  # YYYY-MM-DD
    steps: Mapped[int | None] = mapped_column(Integer, nullable=True)
    distance_m: Mapped[int | None] = mapped_column(Integer, nullable=True)  # walking + running
    exercise_minutes: Mapped[int | None] = mapped_column(Integer, nullable=True)  # Apple exercise ring
    active_energy_kcal: Mapped[int | None] = mapped_column(Integer, nullable=True)
    stand_hours: Mapped[int | None] = mapped_column(Integer, nullable=True)
    workouts: Mapped[list] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)


class HealthMetric(Base):
    """One daily Apple Health reading, e.g. resting_heart_rate_bpm = 52 on a date.

    A flexible store for everything Health offers (heart, body, nutrition,
    sleep stages, mobility, activity), so new readings need no schema change.
    Keys and units are defined by the app's catalog
    (mobile/src/lib/healthkit/catalog.ts). Never sent to Jester/Eva.
    """

    __tablename__ = "health_metrics"
    __table_args__ = (
        UniqueConstraint("user_id", "metric_date", "metric", name="uq_health_metrics_user_date_metric"),
    )

    metric_id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    user_id: Mapped[str | None] = _user_fk()
    metric_date: Mapped[str] = mapped_column(String, nullable=False, index=True)  # YYYY-MM-DD
    metric: Mapped[str] = mapped_column(String, nullable=False, index=True)
    value: Mapped[float] = mapped_column(Float, nullable=False)
    unit: Mapped[str | None] = mapped_column(String, nullable=True)
    source: Mapped[str] = mapped_column(String, default="healthkit")
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)


class OutboxEvent(Base):
    __tablename__ = "outbox_events"
    # AUTOINCREMENT: a seq is never reused, so the Eva feed cursor only goes up.
    __table_args__ = {"sqlite_autoincrement": True}

    # Feed cursor for GET /api/eva/changes (ASC-74).
    seq: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    outbox_id: Mapped[str] = mapped_column(String, unique=True, nullable=False, default=_uuid)
    user_id: Mapped[str | None] = _user_fk()
    event_type: Mapped[str] = mapped_column(String, nullable=False)  # workout_logged|milestone|routine_reverted
    payload: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    status: Mapped[str] = mapped_column(String, default="pending", index=True)  # pending|sent|failed
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    next_attempt_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
