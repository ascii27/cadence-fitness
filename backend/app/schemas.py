"""Pydantic request/response schemas."""
from __future__ import annotations

from datetime import datetime
from typing import Any, Literal, Optional

from pydantic import BaseModel, Field


# ---- Routine ----
class Exercise(BaseModel):
    name: str
    reps: Optional[int] = None
    note: Optional[str] = None
    slug: Optional[str] = None  # references a catalog exercise (app shows its visual + instructions)


# ---- Exercise catalog ----
class CatalogExercise(BaseModel):
    slug: str
    name: str
    category: str
    target: list[str]
    difficulty: str
    low_impact: bool
    equipment: str = "none"
    unit: str
    instructions: list[str]
    cues: list[str]
    image: str  # path to the SVG visual, e.g. /exercises/push-up.svg


class FallbackSession(BaseModel):
    """A minimum-viable alternative for a disrupted (office) day."""
    session_type: str
    label: Optional[str] = None
    modality: Optional[str] = None
    duration_minutes: Optional[int] = None
    exercises: list[Exercise] = Field(default_factory=list)
    hr_zone: Optional[str] = None
    hr_cap_bpm: Optional[int] = None
    progression_rule: Optional[str] = None


class RoutineDay(BaseModel):
    day_of_week: str
    session_type: str  # strength | run | mobility | rest
    label: Optional[str] = None
    modality: Optional[str] = None  # amrap | continuous
    duration_minutes: Optional[int] = None
    exercises: list[Exercise] = Field(default_factory=list)
    hr_zone: Optional[str] = None
    hr_cap_bpm: Optional[int] = None
    progression_rule: Optional[str] = None
    fallback_session: Optional[FallbackSession] = None


class RoutineOut(BaseModel):
    routine_id: str
    version: int
    created_at: datetime
    source: str
    reason: Optional[str] = None
    days: list[RoutineDay]
    is_current: bool
    # Eva-banner signal: present + unacknowledged Eva update within revert window.
    eva_update_pending: bool = False
    eva_applied_at: Optional[datetime] = None


class RoutineReplaceIn(BaseModel):
    reason: Optional[str] = None
    days: list[RoutineDay]


# ---- Goals ----
class GoalsOut(BaseModel):
    goals: list[str]
    constraints: dict[str, Any]
    updated_at: datetime
    updated_by: str


class GoalsPatchIn(BaseModel):
    goals: Optional[list[str]] = None
    constraints: Optional[dict[str, Any]] = None


# ---- Sessions ----
class HealthMetrics(BaseModel):
    avg_hr_bpm: Optional[int] = None
    max_hr_bpm: Optional[int] = None
    active_energy_kcal: Optional[int] = None
    hrv_ms: Optional[int] = None


class DerivedSession(BaseModel):
    day_of_week: str
    session_type: str
    label: Optional[str] = None
    modality: Optional[str] = None
    duration_minutes: Optional[int] = None
    exercises: list[Exercise] = Field(default_factory=list)
    hr_zone: Optional[str] = None
    hr_cap_bpm: Optional[int] = None
    progression_rule: Optional[str] = None
    is_rest: bool = False
    swapped: bool = False
    swap_reason: Optional[str] = None
    routine_version: Optional[int] = None


class SessionLogOut(BaseModel):
    log_id: str
    logged_at: datetime
    session_date: str
    day_of_week: str
    session_type: str
    label: Optional[str] = None
    status: Optional[str] = None
    swap_reason: Optional[str] = None
    readiness: Optional[str] = None
    duration_minutes: Optional[int] = None
    rounds_completed: Optional[int] = None
    rating: Optional[int] = None
    notes: Optional[str] = None
    source: str
    health_metrics: dict[str, Any] = Field(default_factory=dict)
    routine_version: Optional[int] = None
    day_context: str = "normal"
    variant: Optional[str] = None

    model_config = {"from_attributes": True}


class DelayInfoOut(BaseModel):
    delay_id: str
    direction: Literal["away", "incoming"]
    from_date: str
    to_date: str


class DelayIn(BaseModel):
    session_date: str
    today: Optional[str] = None  # client local date; defaults to server date


class TodayOut(BaseModel):
    session_date: str
    session: DerivedSession
    log: Optional[SessionLogOut] = None
    readiness_answered: bool = False
    streak: int = 0
    relativity: Literal["past", "today", "future"] = "today"
    can_delay: bool = False
    delay: Optional[DelayInfoOut] = None
    day_context: Literal["normal", "office_day"] = "normal"


class ReadinessIn(BaseModel):
    readiness: Literal["great", "tired", "joint_pain"]
    session_date: Optional[str] = None  # defaults to today


class DayContextIn(BaseModel):
    day_context: Literal["normal", "office_day"]
    session_date: Optional[str] = None  # defaults to today


class LogCreateIn(BaseModel):
    status: Literal["completed", "partial", "missed", "swapped"]
    duration_minutes: int
    session_date: Optional[str] = None  # defaults to today; allows past-date logging
    session_type: Optional[str] = None
    label: Optional[str] = None
    rounds_completed: Optional[int] = None
    rating: Optional[int] = Field(default=None, ge=1, le=5)
    notes: Optional[str] = None
    swap_reason: Optional[str] = None
    variant: Optional[Literal["primary", "fallback", "swapped"]] = None


class LogPatchIn(BaseModel):
    status: Optional[Literal["completed", "partial", "missed", "swapped"]] = None
    duration_minutes: Optional[int] = None
    rounds_completed: Optional[int] = None
    rating: Optional[int] = Field(default=None, ge=1, le=5)
    notes: Optional[str] = None
    variant: Optional[Literal["primary", "fallback", "swapped"]] = None


class LogSaveResult(BaseModel):
    log: SessionLogOut
    streak: int
    milestone_hit: Optional[int] = None


# ---- Adherence / State ----
class WeeklySummary(BaseModel):
    week_start: str
    planned: int
    completed: int


class AdherenceOut(BaseModel):
    current_streak: int
    longest_streak: int
    weeks: list[WeeklySummary]


class StateOut(BaseModel):
    routine_version: int
    last_log_date: Optional[str] = None
    adherence_30d: dict[str, Any]


class MeOut(BaseModel):
    email: str


# ---- Vitals (daily health entries) ----
class HealthEntryIn(BaseModel):
    """Partial-friendly: every field optional; only set fields are written.

    Use `.model_dump(exclude_unset=True)` so an unsent field is left untouched
    rather than cleared.
    """
    weight_kg: Optional[float] = Field(default=None, ge=20, le=400)
    systolic: Optional[int] = Field(default=None, ge=60, le=260)
    diastolic: Optional[int] = Field(default=None, ge=40, le=160)
    pulse: Optional[int] = Field(default=None, ge=30, le=220)
    sleep_minutes: Optional[int] = Field(default=None, ge=0, le=1440)
    sleep_quality: Optional[int] = Field(default=None, ge=1, le=5)
    notes: Optional[str] = None


class HealthEntryOut(BaseModel):
    entry_date: str
    weight_kg: Optional[float] = None
    systolic: Optional[int] = None
    diastolic: Optional[int] = None
    pulse: Optional[int] = None
    sleep_minutes: Optional[int] = None
    sleep_quality: Optional[int] = None
    notes: Optional[str] = None
    source: str = "manual"
    updated_at: datetime

    model_config = {"from_attributes": True}
