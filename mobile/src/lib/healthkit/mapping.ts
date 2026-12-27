/**
 * Pure HealthKit ↔ Cadence mapping. No native calls here, so it is unit-tested
 * directly; `native.ts` feeds it plain objects.
 */
import { isoAddDays, isoOf, localDate } from "../format";
import type {
  ActivityImportDay,
  ActivityWorkout,
  HealthMetrics,
  SessionLog,
  SessionType,
  VitalsImportItem,
} from "../types";

// ---- Plain shapes (decoupled from the library's proxies) ----
export interface PlainQuantity {
  startDate: Date;
  endDate: Date;
  quantity: number;
}

export interface PlainBloodPressure {
  startDate: Date;
  endDate: Date;
  systolic: number;
  diastolic: number;
  /** Only on readings Cadence took with the cuff. */
  pulse?: number;
}

export interface PlainSleep {
  startDate: Date;
  endDate: Date;
  /** HKCategoryValueSleepAnalysis */
  value: number;
}

export interface PlainWorkout {
  uuid: string;
  activityType: number;
  startDate: Date;
  endDate: Date;
  durationSeconds: number;
  sourceBundleId: string;
  sourceName: string;
  /** Total energy burned, if the workout recorded it. */
  energyKcal?: number | null;
}

/** One local day's cumulative sum of a quantity (steps, metres, minutes, kcal). */
export interface PlainDailySum {
  date: string;
  value: number;
}

export interface PlainInterval {
  startDate: Date;
  endDate: Date;
}

export interface PlainStandHour {
  startDate: Date;
  /** HKCategoryValueAppleStandHour: 0 stood, 1 idle */
  value: number;
}

// HKCategoryValueSleepAnalysis: 0 inBed, 1 asleepUnspecified, 2 awake, 3 core, 4 deep, 5 REM.
const ASLEEP_VALUES = new Set([1, 3, 4, 5]);

// HKWorkoutActivityType raw values.
export const HK_ACTIVITY = {
  functionalStrengthTraining: 20,
  running: 37,
  traditionalStrengthTraining: 50,
  flexibility: 62,
  walking: 52,
  cycling: 13,
  hiking: 24,
  yoga: 57,
  swimming: 46,
  highIntensityIntervalTraining: 63,
  mixedCardio: 73,
  elliptical: 16,
  rowing: 35,
  cardioDance: 77,
  boxing: 8,
  kickboxing: 65,
  pickleball: 79,
  barre: 58,
  stairs: 68,
  pilates: 66,
  coreTraining: 59,
  crossTraining: 11,
  stairClimbing: 44,
  tennis: 48,
  soccer: 41,
  basketball: 6,
  golf: 21,
  climbing: 9,
  other: 3000,
} as const;

const ACTIVITY_NAMES: Record<number, string> = Object.fromEntries(
  Object.entries(HK_ACTIVITY).map(([name, v]) => [v, name]),
);

export function activityName(type: number): string {
  const raw = ACTIVITY_NAMES[type] ?? "workout";
  return raw
    .replace(/([A-Z])/g, " $1")
    .replace(/^./, (c) => c.toUpperCase())
    .trim();
}

/** Cadence session → Apple workout type. Rest/missed sessions aren't written. */
export function workoutActivityFor(sessionType: SessionType | string): number | null {
  switch (sessionType) {
    case "run":
      return HK_ACTIVITY.running;
    case "strength":
      return HK_ACTIVITY.functionalStrengthTraining;
    case "mobility":
      return HK_ACTIVITY.flexibility;
    default:
      return null;
  }
}

// ---- Vitals in ----

/** Dates to sync: last 14 days on first sync, else from the day before the last sync. */
export function syncDates(lastSynced: string | null, today: string): string[] {
  const start = lastSynced ? isoAddDays(lastSynced, -1) : isoAddDays(today, -13);
  const floor = isoAddDays(today, -60); // never backfill more than this in one go
  const dates: string[] = [];
  for (let d = start < floor ? floor : start; d <= today; d = isoAddDays(d, 1)) dates.push(d);
  return dates;
}

/** Latest sample per local calendar day (by end time). */
export function latestPerDay<T extends { endDate: Date }>(samples: readonly T[]): Map<string, T> {
  const out = new Map<string, T>();
  for (const s of samples) {
    const day = isoOf(s.endDate);
    const prev = out.get(day);
    if (!prev || s.endDate.getTime() > prev.endDate.getTime()) out.set(day, s);
  }
  return out;
}

/** The 18:00 → 18:00 window for the night ending on `morning` (local date). */
function nightWindow(morning: string): { start: number; end: number } {
  const end = localDate(morning);
  end.setHours(18, 0, 0, 0);
  return { start: end.getTime() - 24 * 60 * 60 * 1000, end: end.getTime() };
}

/** Minutes covered by the intervals within [start, end), overlaps counted once. */
export function unionMinutes(intervals: readonly PlainInterval[], start: number, end: number): number | null {
  const clipped = intervals
    .map((s) => [Math.max(s.startDate.getTime(), start), Math.min(s.endDate.getTime(), end)])
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0]);
  if (clipped.length === 0) return null;
  let total = 0;
  let [curA, curB] = clipped[0];
  for (const [a, b] of clipped.slice(1)) {
    if (a <= curB) {
      curB = Math.max(curB, b);
    } else {
      total += curB - curA;
      [curA, curB] = [a, b];
    }
  }
  total += curB - curA;
  return Math.round(total / 60000);
}

/**
 * Asleep minutes for the night ending on `morning` (local date): asleep-stage
 * samples within 18:00 the evening before → 18:00 that day, clipped to the
 * window, with overlaps (e.g. Watch + iPhone both recording) counted once.
 */
export function sleepMinutesForMorning(samples: readonly PlainSleep[], morning: string): number | null {
  const { start, end } = nightWindow(morning);
  return unionMinutes(samples.filter((s) => ASLEEP_VALUES.has(s.value)), start, end);
}

const SLEEP_STAGE_KEYS: [string, ReadonlySet<number>][] = [
  ["sleep_in_bed_minutes", new Set([0])],
  ["sleep_asleep_minutes", ASLEEP_VALUES],
  ["sleep_core_minutes", new Set([3])],
  ["sleep_deep_minutes", new Set([4])],
  ["sleep_rem_minutes", new Set([5])],
  ["sleep_awake_minutes", new Set([2])],
];

/** Minutes per sleep stage for the night ending on `morning`; stages with no data are omitted. */
export function sleepStagesForMorning(samples: readonly PlainSleep[], morning: string): Record<string, number> {
  const { start, end } = nightWindow(morning);
  const out: Record<string, number> = {};
  for (const [key, values] of SLEEP_STAGE_KEYS) {
    const mins = unionMinutes(samples.filter((s) => values.has(s.value)), start, end);
    if (mins != null && mins > 0) out[key] = mins;
  }
  return out;
}

/** Mindful minutes per local day (by session start), overlaps counted once. */
export function mindfulMinutesPerDay(sessions: readonly PlainInterval[]): Map<string, number> {
  const byDay = new Map<string, PlainInterval[]>();
  for (const s of sessions) {
    const d = isoOf(s.startDate);
    byDay.set(d, [...(byDay.get(d) ?? []), s]);
  }
  const out = new Map<string, number>();
  for (const [d, list] of byDay) {
    const mins = unionMinutes(list, -Infinity, Infinity);
    if (mins) out.set(d, mins);
  }
  return out;
}

export function buildVitalsImport(
  dates: readonly string[],
  weightsKg: readonly PlainQuantity[],
  bloodPressure: readonly PlainBloodPressure[],
  sleep: readonly PlainSleep[],
): VitalsImportItem[] {
  const weightByDay = latestPerDay(weightsKg);
  const bpByDay = latestPerDay(bloodPressure);
  const items: VitalsImportItem[] = [];
  for (const date of dates) {
    const item: VitalsImportItem = { entry_date: date };
    const w = weightByDay.get(date);
    if (w) item.weight_kg = Math.round(w.quantity * 10) / 10;
    const bp = bpByDay.get(date);
    if (bp) {
      item.systolic = Math.round(bp.systolic);
      item.diastolic = Math.round(bp.diastolic);
      if (bp.pulse != null) item.pulse = Math.round(bp.pulse);
    }
    const mins = sleepMinutesForMorning(sleep, date);
    if (mins != null && mins > 0) item.sleep_minutes = mins;
    if (Object.keys(item).length > 1) items.push(item);
  }
  return items;
}

// ---- Workouts in ----

/** Workouts not written by this app. */
export function externalWorkouts(workouts: readonly PlainWorkout[], bundleId: string): PlainWorkout[] {
  return workouts.filter((w) => w.sourceBundleId !== bundleId);
}

/** Local-day bounds [start, end) for a YYYY-MM-DD date. */
export function dayBounds(date: string): { start: Date; end: Date } {
  const start = localDate(date);
  const end = localDate(isoAddDays(date, 1));
  return { start, end };
}

export function workoutsOnDate(workouts: readonly PlainWorkout[], date: string): PlainWorkout[] {
  return workouts.filter((w) => isoOf(w.startDate) === date);
}

export function durationMinutes(w: PlainWorkout): number {
  return Math.max(1, Math.round(w.durationSeconds / 60));
}

export function toHealthMetrics(stats: {
  avgHr?: number | null;
  maxHr?: number | null;
  energyKcal?: number | null;
  hrvMs?: number | null;
}): HealthMetrics {
  const r = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? null : Math.round(n));
  return {
    avg_hr_bpm: r(stats.avgHr),
    max_hr_bpm: r(stats.maxHr),
    active_energy_kcal: r(stats.energyKcal),
    hrv_ms: r(stats.hrvMs),
  };
}

// ---- Health metrics in ----

export interface MetricReading {
  value: number;
  unit: string | null;
}

export interface MetricsImportDay {
  metric_date: string;
  /** null clears a reading Health no longer has; keys whose query failed are left out. */
  metrics: Record<string, MetricReading | null>;
}

export interface MetricResult {
  /** Metric keys this result covers (even with no data, so stale values clear). */
  keys: readonly string[];
  unit: string | null;
  scale?: number;
  rows: readonly { date: string; key: string; value: number }[];
}

/** Round to a sensible precision for storage (no float noise like 0.30000000000000004). */
export function roundMetric(v: number): number {
  const abs = Math.abs(v);
  const dp = abs >= 1000 ? 0 : abs >= 1 ? 2 : 4;
  return Math.round(v * 10 ** dp) / 10 ** dp;
}

/** One import item per date from the per-metric query results. */
export function buildMetricsImport(dates: readonly string[], results: readonly MetricResult[]): MetricsImportDay[] {
  return dates.map((date) => {
    const metrics: Record<string, MetricReading | null> = {};
    for (const r of results) {
      for (const key of r.keys) metrics[key] = null;
      for (const row of r.rows) {
        if (row.date !== date || !Number.isFinite(row.value)) continue;
        metrics[row.key] = { value: roundMetric(row.value * (r.scale ?? 1)), unit: r.unit };
      }
    }
    return { metric_date: date, metrics };
  });
}

// ---- Activity in ----

/** Workouts shorter than this don't credit a day (mirrors the backend). */
export const MIN_CREDIT_WORKOUT_MINUTES = 10;

/** Stood hours per local day (HKCategoryValueAppleStandHour.stood = 0). */
export function standHoursPerDay(samples: readonly PlainStandHour[]): Map<string, number> {
  const hours = new Map<string, Set<number>>();
  for (const s of samples) {
    if (s.value !== 0) continue;
    const day = isoOf(s.startDate);
    const set = hours.get(day) ?? new Set<number>();
    set.add(s.startDate.getHours());
    hours.set(day, set);
  }
  return new Map([...hours].map(([d, set]) => [d, set.size]));
}

export function toActivityWorkout(w: PlainWorkout): ActivityWorkout {
  return {
    uuid: w.uuid,
    activity_type: w.activityType,
    name: activityName(w.activityType),
    start: w.startDate.toISOString(),
    duration_minutes: durationMinutes(w),
    source_name: w.sourceName || null,
    energy_kcal: w.energyKcal != null && Number.isFinite(w.energyKcal) ? Math.round(w.energyKcal) : null,
  };
}

export interface DailyActivityInput {
  steps: readonly PlainDailySum[];
  distanceM: readonly PlainDailySum[];
  exerciseMinutes: readonly PlainDailySum[];
  activeEnergyKcal: readonly PlainDailySum[];
  stand: readonly PlainStandHour[];
  /** External workouts only (see externalWorkouts). */
  workouts: readonly PlainWorkout[];
}

/**
 * One import item per date. Every date in range is sent (even if empty) so a
 * day whose activity Health no longer has is cleared server-side; the server
 * skips creating rows for empty days.
 */
export function buildActivityImport(dates: readonly string[], input: DailyActivityInput): ActivityImportDay[] {
  const byDate = (rows: readonly PlainDailySum[]) => {
    const m = new Map<string, number>();
    for (const r of rows) if (Number.isFinite(r.value)) m.set(r.date, (m.get(r.date) ?? 0) + r.value);
    return m;
  };
  const steps = byDate(input.steps);
  const dist = byDate(input.distanceM);
  const exercise = byDate(input.exerciseMinutes);
  const energy = byDate(input.activeEnergyKcal);
  const stand = standHoursPerDay(input.stand);
  const pos = (n: number | undefined) => (n != null && n > 0 ? Math.round(n) : null);

  return dates.map((date) => ({
    activity_date: date,
    steps: pos(steps.get(date)),
    distance_m: pos(dist.get(date)),
    exercise_minutes: pos(exercise.get(date)),
    active_energy_kcal: pos(energy.get(date)),
    stand_hours: pos(stand.get(date)),
    workouts: workoutsOnDate(input.workouts, date).map(toActivityWorkout),
  }));
}

/**
 * Health workouts worth suggesting for a day's session: from other apps, not
 * already linked to the log, longest first.
 */
export function suggestableWorkouts<T extends { uuid: string; duration_minutes: number }>(
  workouts: readonly T[],
  linkedUuid: string | null | undefined,
): T[] {
  return workouts.filter((w) => w.uuid !== linkedUuid).sort((a, b) => b.duration_minutes - a.duration_minutes);
}

// ---- Sessions out ----

/** When to place a written workout: ends now (today) or 12:00 local (past day). */
export function workoutWindow(date: string, durationMin: number, now: Date = new Date()): { start: Date; end: Date } {
  let end: Date;
  if (date === isoOf(now)) {
    end = now;
  } else {
    end = localDate(date);
    end.setHours(12, 0, 0, 0);
  }
  return { start: new Date(end.getTime() - durationMin * 60000), end };
}

export type WriteDecision =
  | { action: "none"; reason: string }
  | { action: "write"; activityType: number }
  | { action: "rewrite"; activityType: number; deleteUuid: string }
  | { action: "delete"; deleteUuid: string };

/**
 * Decide what to do in Apple Health after a log save.
 *
 * - Logs linked to an imported Health workout (`source: healthkit`) are never
 *   written — the workout is already there.
 * - A log this app already wrote is rewritten when duration/status changed,
 *   or its workout deleted when it no longer qualifies.
 * - A new write happens only if Health has no workout from another source on
 *   that date (guards against duplicating a Watch/Strava session the user
 *   didn't link).
 */
export function decideSessionWrite(
  log: Pick<SessionLog, "status" | "session_type" | "duration_minutes" | "source" | "healthkit_workout_id">,
  previous: Pick<SessionLog, "status" | "duration_minutes"> | null,
  externalWorkoutsThatDay: number,
): WriteDecision {
  if (log.source === "healthkit") return { action: "none", reason: "linked to a Health workout" };
  const activityType = workoutActivityFor(log.session_type);
  const qualifies =
    (log.status === "completed" || log.status === "partial") &&
    activityType != null &&
    (log.duration_minutes ?? 0) > 0;

  if (log.healthkit_workout_id) {
    if (!qualifies) return { action: "delete", deleteUuid: log.healthkit_workout_id };
    const changed =
      !previous || previous.status !== log.status || previous.duration_minutes !== log.duration_minutes;
    if (!changed) return { action: "none", reason: "already in Health" };
    return { action: "rewrite", activityType: activityType!, deleteUuid: log.healthkit_workout_id };
  }
  if (!qualifies) return { action: "none", reason: "not a completed session" };
  if (externalWorkoutsThatDay > 0) return { action: "none", reason: "Health already has a workout that day" };
  return { action: "write", activityType: activityType! };
}
