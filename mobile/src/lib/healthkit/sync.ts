/**
 * Apple Health sync orchestration: vitals, every catalog reading (see
 * catalog.ts) and daily activity in, workouts in
 * (for Today and the Log screen), sessions out. Sync state lives in AsyncStorage and is cleared on
 * sign-out.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";

import { api } from "../api";
import { BUNDLE_ID } from "../config";
import { isoAddDays, localDate, todayISO } from "../format";
import type { LogPatch, SessionLog, VitalsImportResult } from "../types";
import { MINDFUL_METRIC, metricsForIos, SLEEP_METRICS } from "./catalog";
import {
  buildActivityImport,
  buildMetricsImport,
  buildVitalsImport,
  mindfulMinutesPerDay,
  sleepStagesForMorning,
  type MetricResult,
  type PlainDailySum,
  type PlainSleep,
  dayBounds,
  decideSessionWrite,
  externalWorkouts,
  syncDates,
  workoutWindow,
  type PlainWorkout,
} from "./mapping";
import * as hk from "./native";

const K_CONNECTED = "cadence.hk.connected";
const K_LAST_DATE = "cadence.hk.last_synced_date";
const K_LAST_AT = "cadence.hk.last_sync_at";
const K_LAST_ERROR = "cadence.hk.last_error";
const K_PERMS = "cadence.hk.permissions_version";

export const SYNC_DEBOUNCE_MS = 10 * 60 * 1000;

export async function isConnected(): Promise<boolean> {
  return hk.available() && (await AsyncStorage.getItem(K_CONNECTED)) === "1";
}

/** Ask for permissions (onboarding / Settings) and remember the user opted in. */
export async function connect(): Promise<boolean> {
  if (!hk.available()) return false;
  const ok = await hk.requestPermissions();
  if (ok) {
    await AsyncStorage.multiSet([
      [K_CONNECTED, "1"],
      [K_PERMS, String(hk.PERMISSIONS_VERSION)],
    ]);
  }
  return ok;
}

/** Re-ask once after READ/SHARE gain types, so Apple shows the sheet for the new ones. */
async function ensureCurrentPermissions(): Promise<void> {
  if (Number((await AsyncStorage.getItem(K_PERMS)) ?? "1") >= hk.PERMISSIONS_VERSION) return;
  await hk.requestPermissions();
  await AsyncStorage.setItem(K_PERMS, String(hk.PERMISSIONS_VERSION));
}

// ---- Sync errors (shown on Today and in Settings, never swallowed) ----
type ErrorListener = (message: string | null) => void;
const errorListeners = new Set<ErrorListener>();

export function onSyncErrorChange(fn: ErrorListener): () => void {
  errorListeners.add(fn);
  return () => errorListeners.delete(fn);
}

export async function lastSyncError(): Promise<string | null> {
  return AsyncStorage.getItem(K_LAST_ERROR);
}

async function setSyncError(message: string | null): Promise<void> {
  if (message) await AsyncStorage.setItem(K_LAST_ERROR, message);
  else await AsyncStorage.removeItem(K_LAST_ERROR);
  for (const fn of errorListeners) fn(message);
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function lastSyncAt(): Promise<Date | null> {
  const v = await AsyncStorage.getItem(K_LAST_AT);
  return v ? new Date(Number(v)) : null;
}

export async function clearHealthState(): Promise<void> {
  await AsyncStorage.multiRemove([K_CONNECTED, K_LAST_DATE, K_LAST_AT, K_LAST_ERROR, K_PERMS]);
}

export interface HealthSyncResult {
  skipped?: "not_connected" | "debounced";
  /** Dates whose vitals changed. */
  updated: string[];
  /** Dates whose activity changed. */
  activityUpdated: string[];
  /** Dates whose other Health readings changed. */
  metricsUpdated: string[];
  /** One message per part that failed (vitals, activity). Also stored for the UI. */
  errors: string[];
}

/**
 * Read vitals and daily activity from Health and merge them into Cadence
 * (manual vitals win server-side; typed logs win over activity credit).
 * Vitals, readings and activity are independent: one failing doesn't block
 * the others, and one reading failing doesn't block the other readings. If a
 * whole part fails the window isn't advanced or debounced, so the next
 * foreground retries it; a few unreadable types are reported but don't.
 */
export async function syncHealth({ force = false, now = new Date() } = {}): Promise<HealthSyncResult> {
  const empty = { updated: [], activityUpdated: [], metricsUpdated: [], errors: [] };
  if (!(await isConnected())) return { skipped: "not_connected", ...empty };
  const last = await lastSyncAt();
  if (!force && last && now.getTime() - last.getTime() < SYNC_DEBOUNCE_MS) {
    return { skipped: "debounced", ...empty };
  }

  try {
    await ensureCurrentPermissions();
  } catch {
    /* the reads below report anything that matters */
  }

  const today = todayISO();
  const lastDate = await AsyncStorage.getItem(K_LAST_DATE);
  const dates = syncDates(lastDate, today);
  const dayStart = localDate(dates[0]);
  const end = now;
  const errors: string[] = [];
  // Errors that mean the window should be retried (vs. a few readings failing).
  let blocking = false;

  // Sleep for the first morning starts the evening before.
  const nightStart = localDate(isoAddDays(dates[0], -1));
  let sleepSamples: PlainSleep[] | null = null;

  let updated: string[] = [];
  try {
    const [weights, bp, sleep] = await Promise.all([
      hk.bodyMassKg(nightStart, end),
      hk.bloodPressure(nightStart, end),
      hk.sleep(nightStart, end),
    ]);
    sleepSamples = sleep;
    const entries = buildVitalsImport(dates, weights, bp, sleep);
    if (entries.length) {
      const res = await api.post<VitalsImportResult>("/api/vitals/import", { entries });
      updated = res.updated;
    }
  } catch (e) {
    errors.push(`Vitals: ${errorText(e)}`);
    blocking = true;
  }

  // Every catalog reading, one statistics query each; one failing doesn't stop the rest.
  const catalog = metricsForIos(hk.iosMajor());
  const settled = await Promise.allSettled(catalog.map((m) => hk.dailyStatistics(m, dayStart, end)));
  const results: MetricResult[] = [];
  const failed: string[] = [];
  settled.forEach((r, i) => {
    const m = catalog[i];
    if (r.status === "fulfilled") {
      results.push({ keys: Object.values(m.stats) as string[], unit: m.unit ?? m.hkUnit, scale: m.scale, rows: r.value });
    } else {
      failed.push(`${m.label} (${errorText(r.reason)})`);
    }
  });
  if (sleepSamples) {
    results.push({
      keys: Object.keys(SLEEP_METRICS),
      unit: "min",
      rows: dates.flatMap((d) =>
        Object.entries(sleepStagesForMorning(sleepSamples!, d)).map(([key, value]) => ({ date: d, key, value })),
      ),
    });
  }
  try {
    const mindful = mindfulMinutesPerDay(await hk.mindfulSessions(dayStart, end));
    results.push({
      keys: [MINDFUL_METRIC.key],
      unit: "min",
      rows: [...mindful].map(([date, value]) => ({ date, key: MINDFUL_METRIC.key, value })),
    });
  } catch (e) {
    failed.push(`${MINDFUL_METRIC.label} (${errorText(e)})`);
  }
  if (failed.length) errors.push(`Couldn't read ${failed.length} reading(s): ${failed.slice(0, 3).join(", ")}`);

  let metricsUpdated: string[] = [];
  try {
    const res = await api.post<{ updated: string[] }>("/api/health-metrics/import", {
      days: buildMetricsImport(dates, results),
    });
    metricsUpdated = res.updated;
  } catch (e) {
    errors.push(`Health readings: ${errorText(e)}`);
    blocking = true;
  }

  // Activity totals reuse the catalog results (no second read of the same types).
  const rowsFor = (key: string): PlainDailySum[] =>
    results.flatMap((r) => r.rows.filter((row) => row.key === key).map(({ date, value }) => ({ date, value })));
  let activityUpdated: string[] = [];
  try {
    const [stand, workouts] = await Promise.all([hk.standHours(dayStart, end), hk.workouts(dayStart, end)]);
    const days = buildActivityImport(dates, {
      steps: rowsFor("steps"),
      distanceM: rowsFor("distance_walking_running_m"),
      exerciseMinutes: rowsFor("exercise_minutes"),
      activeEnergyKcal: rowsFor("active_energy_kcal"),
      stand,
      workouts: externalWorkouts(workouts, BUNDLE_ID),
    });
    const res = await api.post<{ updated: string[] }>("/api/activity/import", { days });
    activityUpdated = res.updated;
  } catch (e) {
    errors.push(`Activity: ${errorText(e)}`);
    blocking = true;
  }

  await setSyncError(errors.length ? errors.join(" · ") : null);
  if (!blocking) {
    await AsyncStorage.multiSet([
      [K_LAST_DATE, today],
      [K_LAST_AT, String(now.getTime())],
    ]);
  }
  return { updated, activityUpdated, metricsUpdated, errors };
}

/** Health workouts on a date that this app didn't write. */
export async function externalWorkoutsOn(date: string): Promise<PlainWorkout[]> {
  if (!(await isConnected())) return [];
  const { start, end } = dayBounds(date);
  return externalWorkouts(await hk.workouts(start, end), BUNDLE_ID);
}

export const workoutMetrics = hk.workoutMetrics;

/**
 * After a successful log save, mirror it into Apple Health (write, rewrite or
 * delete our workout) and record the workout UUID on the log. Best-effort:
 * Health failures never fail the save.
 */
export async function mirrorSessionToHealth(
  log: SessionLog,
  previous: Pick<SessionLog, "status" | "duration_minutes"> | null,
): Promise<string | null> {
  if (!(await isConnected())) return null;
  const others = log.source === "healthkit" ? [] : await externalWorkoutsOn(log.session_date);
  const decision = decideSessionWrite(log, previous, others.length);
  if (decision.action === "none") return log.healthkit_workout_id;

  if (decision.action === "delete" || decision.action === "rewrite") {
    try {
      await hk.deleteWorkout(decision.deleteUuid);
    } catch {
      /* already gone */
    }
  }
  let uuid: string | null = null;
  if (decision.action === "write" || decision.action === "rewrite") {
    const { start, end } = workoutWindow(log.session_date, log.duration_minutes ?? 0);
    uuid = await hk.saveWorkout(decision.activityType, start, end, log.log_id);
  }
  const patch: LogPatch = { healthkit_workout_id: uuid };
  await api.patch<SessionLog>(`/api/sessions/${log.log_id}`, patch);
  return uuid;
}
