export type SessionType = "run" | "strength" | "mobility" | "rest";
export type Status = "completed" | "partial" | "missed" | "swapped";
export type Readiness = "great" | "tired" | "joint_pain";
export type DayContext = "normal" | "office_day";
export type Variant = "primary" | "fallback" | "swapped";

export interface Exercise {
  name: string;
  reps: number | null;
  note: string | null;
  slug?: string | null;
}

export interface CatalogExercise {
  slug: string;
  name: string;
  category: string;
  target: string[];
  difficulty: string;
  low_impact: boolean;
  equipment: string;
  unit: string;
  instructions: string[];
  cues: string[];
  image: string;
}

export interface DerivedSession {
  day_of_week: string;
  session_type: SessionType;
  label: string | null;
  modality: string | null;
  duration_minutes: number | null;
  exercises: Exercise[];
  hr_zone: string | null;
  hr_cap_bpm: number | null;
  progression_rule: string | null;
  is_rest: boolean;
  swapped: boolean;
  swap_reason: string | null;
  routine_version: number | null;
}

export interface SessionLog {
  log_id: string;
  logged_at: string;
  session_date: string;
  day_of_week: string;
  session_type: SessionType;
  label: string | null;
  status: Status | null;
  swap_reason: string | null;
  readiness: Readiness | null;
  duration_minutes: number | null;
  rounds_completed: number | null;
  rating: number | null;
  notes: string | null;
  source: "manual" | "healthkit" | string;
  health_metrics: Partial<HealthMetrics>;
  routine_version: number | null;
  day_context: DayContext;
  variant: Variant | null;
  healthkit_workout_id: string | null;
}

export interface HealthMetrics {
  avg_hr_bpm: number | null;
  max_hr_bpm: number | null;
  active_energy_kcal: number | null;
  hrv_ms: number | null;
}

export type Relativity = "past" | "today" | "future";

export interface DelayInfo {
  delay_id: string;
  direction: "away" | "incoming";
  from_date: string;
  to_date: string;
}

export interface TodayResponse {
  session_date: string;
  session: DerivedSession;
  log: SessionLog | null;
  readiness_answered: boolean;
  streak: number;
  relativity: Relativity;
  can_delay: boolean;
  delay: DelayInfo | null;
  day_context: DayContext;
  /** Apple Health activity for this date (ASC-73). */
  activity?: ActivityDay | null;
  /** Set when that activity credits this planned, unlogged day (counts as partial). */
  activity_credit?: ActivityCredit | null;
}

// ---- Activity (Apple Health) ----
export type ActivityCredit = "workout" | "steps";

/** A Health workout from another app/device (Watch, Strava…). */
export interface ActivityWorkout {
  uuid: string;
  activity_type: number;
  name: string;
  /** ISO-8601 start time */
  start: string;
  duration_minutes: number;
  source_name: string | null;
  energy_kcal: number | null;
}

export interface ActivityTotals {
  steps: number | null;
  distance_m: number | null;
  exercise_minutes: number | null;
  active_energy_kcal: number | null;
  stand_hours: number | null;
}

export interface ActivityImportDay extends Partial<ActivityTotals> {
  activity_date: string;
  workouts: ActivityWorkout[];
}

export interface ActivityDay extends ActivityTotals {
  activity_date: string;
  workouts: ActivityWorkout[];
  /** What would credit a planned day: a 10+ min workout or the step goal. */
  credit: ActivityCredit | null;
  updated_at: string;
}

/** Every Apple Health reading stored for a day (keys from healthkit/catalog.ts). */
export interface MetricsDay {
  metric_date: string;
  metrics: Record<string, { value: number; unit: string | null }>;
}

export interface RoutineDay {
  day_of_week: string;
  session_type: SessionType;
  label: string | null;
  modality?: string | null;
  duration_minutes?: number | null;
  exercises?: Exercise[];
  hr_zone?: string | null;
  hr_cap_bpm?: number | null;
  progression_rule?: string | null;
  fallback_session?: FallbackSession | null;
}

export interface FallbackSession {
  session_type: SessionType;
  label: string | null;
  modality?: string | null;
  duration_minutes?: number | null;
  exercises?: Exercise[];
}

export interface Routine {
  routine_id: string;
  version: number;
  created_at: string;
  source: string;
  reason: string | null;
  days: RoutineDay[];
  is_current: boolean;
  eva_update_pending: boolean;
  eva_applied_at: string | null;
}

export interface Goals {
  goals: string[];
  constraints: Record<string, unknown>;
  updated_at: string;
  updated_by: string;
}

export interface WeeklySummary {
  week_start: string;
  planned: number;
  completed: number;
}

export interface Adherence {
  current_streak: number;
  longest_streak: number;
  weeks: WeeklySummary[];
}

export interface LogCreate {
  status: Status;
  duration_minutes: number;
  session_date?: string;
  session_type?: string;
  label?: string;
  rounds_completed?: number | null;
  rating?: number | null;
  notes?: string | null;
  swap_reason?: string | null;
  source?: "manual" | "healthkit";
  health_metrics?: HealthMetrics;
  healthkit_workout_id?: string;
}

export interface LogPatch {
  status?: Status;
  duration_minutes?: number;
  rounds_completed?: number | null;
  rating?: number | null;
  notes?: string | null;
  healthkit_workout_id?: string | null;
}

export interface LogSaveResult {
  log: SessionLog;
  streak: number;
  milestone_hit: number | null;
}

// ---- Vitals (daily health entries) ----
export interface HealthEntry {
  entry_date: string;
  weight_kg: number | null;
  systolic: number | null;
  diastolic: number | null;
  pulse: number | null;
  sleep_minutes: number | null;
  sleep_quality: number | null;
  notes: string | null;
  source: string;
  field_sources?: Record<string, "manual" | "healthkit"> | null;
  updated_at: string;
}

/** PUT body — all fields optional; only sent fields are written. */
export interface HealthEntryInput {
  weight_kg?: number | null;
  systolic?: number | null;
  diastolic?: number | null;
  pulse?: number | null;
  sleep_minutes?: number | null;
  sleep_quality?: number | null;
  notes?: string | null;
}

/** One day of vitals read from Apple Health (metric units). */
export interface VitalsImportItem {
  entry_date: string;
  weight_kg?: number | null;
  systolic?: number | null;
  diastolic?: number | null;
  pulse?: number | null;
  sleep_minutes?: number | null;
}

export interface VitalsImportResult {
  updated: string[];
  entries: HealthEntry[];
}

// ---- Users ----
export type WeightUnit = "kg" | "lb";
export type DistanceUnit = "km" | "mi";

export interface User {
  user_id: string;
  email: string | null;
  display_name: string | null;
  units_weight: WeightUnit;
  units_distance: DistanceUnit;
  timezone: string | null;
  onboarded: boolean;
  eva_coached: boolean;
  /** Daily step goal; reaching it credits a planned day. 0 = off. */
  step_goal?: number;
  /** Food log display units (ASC-62). The API is always metric. */
  units_food?: FoodUnits;
  /** Raise the day's calorie target by logged workout calories. */
  workout_calories_adjust_target?: boolean;
  height_cm?: number | null;
  birth_date?: string | null;
  sex?: "female" | "male" | null;
  goal_weight_kg?: number | null;
}

export type FoodUnits = "metric" | "imperial";

export interface AuthResult {
  token: string;
  user: User;
}

export type Equipment = "none" | "dumbbells" | "gym";

export interface OnboardingInput {
  display_name: string;
  units_weight: WeightUnit;
  units_distance: DistanceUnit;
  timezone: string | null;
  goals: string[];
  constraints: {
    days_per_week: number;
    minutes_per_session: number;
    equipment: Equipment;
    protect: string[];
  };
}
