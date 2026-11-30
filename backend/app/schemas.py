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
    healthkit_workout_id: Optional[str] = None
    updated_at: Optional[datetime] = None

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
    # Apple Health activity for this date (ASC-73), and whether it credits the
    # day: a planned day with no log counts as partial on a workout/step goal.
    activity: Optional["ActivityDayOut"] = None
    activity_credit: Optional[Literal["workout", "steps"]] = None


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
    # HealthKit link: set when the user accepts "Use workout from Health".
    source: Optional[Literal["manual", "healthkit"]] = None
    health_metrics: Optional[HealthMetrics] = None
    healthkit_workout_id: Optional[str] = None


class LogPatchIn(BaseModel):
    status: Optional[Literal["completed", "partial", "missed", "swapped"]] = None
    duration_minutes: Optional[int] = None
    rounds_completed: Optional[int] = None
    rating: Optional[int] = Field(default=None, ge=1, le=5)
    notes: Optional[str] = None
    variant: Optional[Literal["primary", "fallback", "swapped"]] = None
    # Set by the app after it writes this session to Apple Health (or null to unlink).
    healthkit_workout_id: Optional[str] = None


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


# ---- Users / auth ----
class UserOut(BaseModel):
    user_id: str
    email: Optional[str] = None
    display_name: Optional[str] = None
    units_weight: Literal["kg", "lb"] = "kg"
    units_distance: Literal["km", "mi"] = "km"
    timezone: Optional[str] = None
    onboarded: bool = False
    eva_coached: bool = False
    step_goal: int = 10000
    units_food: Literal["metric", "imperial"] = "metric"
    workout_calories_adjust_target: bool = False
    height_cm: Optional[float] = None
    birth_date: Optional[str] = None
    sex: Optional[Literal["female", "male"]] = None
    goal_weight_kg: Optional[float] = None

    @classmethod
    def from_user(cls, user) -> "UserOut":
        return cls(
            user_id=user.user_id,
            email=user.email,
            display_name=user.display_name,
            units_weight=user.units_weight or "kg",
            units_distance=user.units_distance or "km",
            timezone=user.timezone,
            onboarded=user.onboarded_at is not None,
            eva_coached=bool(user.eva_coached),
            step_goal=user.step_goal if user.step_goal is not None else 10000,
            units_food=user.units_food or "metric",
            workout_calories_adjust_target=bool(user.workout_calories_adjust_target),
            height_cm=user.height_cm,
            birth_date=user.birth_date,
            sex=user.sex,
            goal_weight_kg=user.goal_weight_kg,
        )


# Kept for the web app, which reads `email` from /api/auth/me.
MeOut = UserOut


class AppleAuthIn(BaseModel):
    identity_token: str
    full_name: Optional[str] = None  # Apple only sends this on first authorisation


class DevLoginIn(BaseModel):
    fresh: bool = False  # create a brand-new, not-yet-onboarded user


class AuthOut(BaseModel):
    token: str
    user: UserOut


class ProfilePatchIn(BaseModel):
    display_name: Optional[str] = Field(default=None, max_length=80)
    units_weight: Optional[Literal["kg", "lb"]] = None
    units_distance: Optional[Literal["km", "mi"]] = None
    timezone: Optional[str] = None
    step_goal: Optional[int] = Field(default=None, ge=0, le=100000)  # 0 = off
    units_food: Optional[Literal["metric", "imperial"]] = None
    workout_calories_adjust_target: Optional[bool] = None
    # Body profile for the suggested calorie target; null clears.
    height_cm: Optional[float] = Field(default=None, gt=50, lt=280)
    birth_date: Optional[str] = Field(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$")
    sex: Optional[Literal["female", "male"]] = None
    goal_weight_kg: Optional[float] = Field(default=None, gt=20, lt=400)


class OnboardingConstraints(BaseModel):
    days_per_week: int = Field(ge=1, le=7)
    minutes_per_session: int = Field(ge=5, le=240)
    equipment: Literal["none", "dumbbells", "gym"] = "none"
    protect: list[str] = Field(default_factory=list)


class OnboardingIn(BaseModel):
    display_name: str = Field(min_length=1, max_length=80)
    units_weight: Literal["kg", "lb"] = "kg"
    units_distance: Literal["km", "mi"] = "km"
    timezone: Optional[str] = None
    goals: list[str] = Field(min_length=1, max_length=3)
    constraints: OnboardingConstraints


class GoalsUserPatchIn(BaseModel):
    """A user editing their own goals; constraints merge into existing keys."""

    goals: Optional[list[str]] = Field(default=None, min_length=1, max_length=3)
    constraints: Optional[dict[str, Any]] = None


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
    field_sources: Optional[dict[str, str]] = None
    updated_at: datetime

    model_config = {"from_attributes": True}


class VitalsImportItem(BaseModel):
    """One day of Apple Health vitals. Out-of-range values are dropped server-side."""

    entry_date: str
    weight_kg: Optional[float] = None
    systolic: Optional[int] = None
    diastolic: Optional[int] = None
    sleep_minutes: Optional[int] = None


class VitalsImportIn(BaseModel):
    entries: list[VitalsImportItem] = Field(max_length=400)


class VitalsImportOut(BaseModel):
    updated: list[str]  # dates whose stored values changed
    entries: list[HealthEntryOut]


# ---- Activity (Apple Health, ASC-73) ----
class ActivityWorkout(BaseModel):
    """A Health workout from another app/device (Watch, Strava…)."""

    uuid: str = Field(max_length=64)
    activity_type: int
    name: str = Field(max_length=80)
    start: str = Field(max_length=40)  # ISO-8601
    duration_minutes: int = Field(ge=0, le=1440)
    source_name: Optional[str] = Field(default=None, max_length=80)
    energy_kcal: Optional[int] = Field(default=None, ge=0, le=20000)


class ActivityImportDay(BaseModel):
    activity_date: str
    steps: Optional[int] = Field(default=None, ge=0, le=200000)
    distance_m: Optional[int] = Field(default=None, ge=0, le=500000)
    exercise_minutes: Optional[int] = Field(default=None, ge=0, le=1440)
    active_energy_kcal: Optional[int] = Field(default=None, ge=0, le=20000)
    stand_hours: Optional[int] = Field(default=None, ge=0, le=24)
    workouts: list[ActivityWorkout] = Field(default_factory=list, max_length=50)


class ActivityImportIn(BaseModel):
    days: list[ActivityImportDay] = Field(max_length=400)


class ActivityDayOut(BaseModel):
    activity_date: str
    steps: Optional[int] = None
    distance_m: Optional[int] = None
    exercise_minutes: Optional[int] = None
    active_energy_kcal: Optional[int] = None
    stand_hours: Optional[int] = None
    workouts: list[ActivityWorkout] = Field(default_factory=list)
    credit: Optional[Literal["workout", "steps"]] = None  # what would credit a planned day
    updated_at: datetime

    model_config = {"from_attributes": True}


class ActivityImportOut(BaseModel):
    updated: list[str]  # dates whose stored values changed


# ---- Health metrics (generic daily Apple Health readings) ----
METRIC_KEY_PATTERN = r"^[a-z][a-z0-9_]{0,63}$"


class MetricValue(BaseModel):
    value: float = Field(ge=-1e7, le=1e7, allow_inf_nan=False)
    unit: Optional[str] = Field(default=None, max_length=24)


class MetricsImportDay(BaseModel):
    """One day of readings. A null value clears that reading; absent keys are left alone."""

    metric_date: str
    metrics: dict[str, Optional[MetricValue]] = Field(max_length=400)


class MetricsImportIn(BaseModel):
    days: list[MetricsImportDay] = Field(max_length=400)


class MetricsImportOut(BaseModel):
    updated: list[str]


class MetricsDayOut(BaseModel):
    metric_date: str
    metrics: dict[str, MetricValue]


class MetricPointOut(BaseModel):
    metric_date: str
    metric: str
    value: float
    unit: Optional[str] = None


TodayOut.model_rebuild()
