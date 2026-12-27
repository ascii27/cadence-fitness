/**
 * Apple Health sync orchestration: vitals, every catalog reading (see
 * catalog.ts) and daily activity in, workouts in
 * (for Today and the Log screen), sessions out, and (once turned on) food
 * nutrition both ways (ASC-86). Sync state lives in AsyncStorage and is
 * cleared on sign-out.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";

import { api } from "../api";
import { BUNDLE_ID } from "../config";
import type { FoodEntry } from "../food/types";
import { NUTRIENT_KEYS } from "../food/types";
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
import { decideFoodWrite, groupNutrition, type HealthFoodImport } from "./nutrition";

const K_CONNECTED = "cadence.hk.connected";
const K_LAST_DATE = "cadence.hk.last_synced_date";
const K_LAST_AT = "cadence.hk.last_sync_at";
const K_LAST_ERROR = "cadence.hk.last_error";
const K_PERMS = "cadence.hk.permissions_version";
// Food sync (ASC-86): opt-in flag, per-type read anchors, write-back cursor,
// and which entry versions are already in Health.
const K_NUTRITION = "cadence.hk.nutrition";
const K_NUTRITION_ANCHORS = "cadence.hk.nutrition_anchors";
const K_FOOD_OUT_CURSOR = "cadence.hk.food_out_cursor";
const K_FOOD_MIRRORED = "cadence.hk.food_mirrored";
// Weigh-ins from a scale (ASC-230): opt-in flag for writing body measurements.
const K_SCALE = "cadence.hk.scale";
// Readings from the blood pressure cuff (ASC-231): the same, for blood pressure.
const K_CUFF = "cadence.hk.cuff";
const FOOD_KEYS = [K_NUTRITION, K_NUTRITION_ANCHORS, K_FOOD_OUT_CURSOR, K_FOOD_MIRRORED];

export const SYNC_DEBOUNCE_MS = 10 * 60 * 1000;

export async function isConnected(): Promise<boolean> {
  return hk.available() && (await AsyncStorage.getItem(K_CONNECTED)) === "1";
}

/**
 * Ask for permissions and remember the user opted in. `nutrition` adds food
 * (read and write); Settings and the Food section pass it, onboarding doesn't.
 * `scale` adds writing weight and body composition, when a scale is connected;
 * `cuff` adds writing blood pressure and pulse.
 */
export async function connect({ nutrition = false, scale = false, cuff = false }: hk.PermissionOptions = {}): Promise<boolean> {
  if (!hk.available()) return false;
  const withFood = nutrition || (await nutritionEnabled());
  const withScale = scale || (await scaleEnabled());
  const withCuff = cuff || (await cuffEnabled());
  const ok = await hk.requestPermissions({ nutrition: withFood, scale: withScale, cuff: withCuff });
  if (ok) {
    await AsyncStorage.multiSet([
      [K_CONNECTED, "1"],
      [K_PERMS, String(hk.PERMISSIONS_VERSION)],
      ...(withFood ? [[K_NUTRITION, "1"] as [string, string]] : []),
      ...(withScale ? [[K_SCALE, "1"] as [string, string]] : []),
      ...(withCuff ? [[K_CUFF, "1"] as [string, string]] : []),
    ]);
  }
  return ok;
}

/** True once the user turned on food sync with Apple Health. */
export async function nutritionEnabled(): Promise<boolean> {
  return (await AsyncStorage.getItem(K_NUTRITION)) === "1";
}

async function scaleEnabled(): Promise<boolean> {
  return (await AsyncStorage.getItem(K_SCALE)) === "1";
}

async function cuffEnabled(): Promise<boolean> {
  return (await AsyncStorage.getItem(K_CUFF)) === "1";
}

/** Re-ask once after READ/SHARE gain types, so Apple shows the sheet for the new ones. */
async function ensureCurrentPermissions(): Promise<void> {
  if (Number((await AsyncStorage.getItem(K_PERMS)) ?? "1") >= hk.PERMISSIONS_VERSION) return;
  await hk.requestPermissions({ nutrition: await nutritionEnabled(), scale: await scaleEnabled(), cuff: await cuffEnabled() });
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
  await AsyncStorage.multiRemove([K_CONNECTED, K_LAST_DATE, K_LAST_AT, K_LAST_ERROR, K_PERMS, K_SCALE, K_CUFF, ...FOOD_KEYS]);
}

export interface HealthSyncResult {
  skipped?: "not_connected" | "debounced";
  /** Dates whose vitals changed. */
  updated: string[];
  /** Dates whose activity changed. */
  activityUpdated: string[];
  /** Dates whose other Health readings changed. */
  metricsUpdated: string[];
  /** Dates whose food entries changed (imports from other apps). */
  foodUpdated: string[];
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
let healthRun: Promise<HealthSyncResult> | null = null;

/**
 * `interactive: false` (background wakes) never shows Apple's permission sheet.
 * Concurrent calls (foreground + a background wake) share one run.
 */
export function syncHealth(opts: { force?: boolean; now?: Date; interactive?: boolean } = {}): Promise<HealthSyncResult> {
  if (healthRun) return healthRun;
  healthRun = runSyncHealth(opts).finally(() => {
    healthRun = null;
  });
  return healthRun;
}

/**
 * Sync something Cadence just wrote to Health. A run already in progress may
 * have read Health before the write, so wait for it and run again.
 */
export async function syncHealthNow(): Promise<HealthSyncResult> {
  while (healthRun) await healthRun.catch(() => undefined);
  return syncHealth({ force: true, interactive: false });
}

async function runSyncHealth({ force = false, now = new Date(), interactive = true } = {}): Promise<HealthSyncResult> {
  const empty = { updated: [], activityUpdated: [], metricsUpdated: [], foodUpdated: [], errors: [] };
  if (!(await isConnected())) return { skipped: "not_connected", ...empty };
  const last = await lastSyncAt();
  if (!force && last && now.getTime() - last.getTime() < SYNC_DEBOUNCE_MS) {
    return { skipped: "debounced", ...empty };
  }

  if (interactive) {
    try {
      await ensureCurrentPermissions();
    } catch {
      /* the reads below report anything that matters */
    }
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

  // Food has its own anchors and cursor, so a failure here never holds back the rest.
  const food = await syncFood({ now });
  const foodUpdated = food.foodUpdated;
  errors.push(...food.errors);

  await setSyncError(errors.length ? errors.join(" · ") : null);
  if (!blocking) {
    await AsyncStorage.multiSet([
      [K_LAST_DATE, today],
      [K_LAST_AT, String(now.getTime())],
    ]);
  }
  return { updated, activityUpdated, metricsUpdated, foodUpdated, errors };
}

// ---- Food (ASC-86) ----
const FOOD_BACKFILL_DAYS = 14;

export interface FoodSyncResult {
  skipped?: "off";
  foodUpdated: string[];
  errors: string[];
}

let foodRun: Promise<FoodSyncResult> | null = null;

/**
 * Food both ways: other apps' food in, Cadence entries out. Not debounced
 * (it's cheap and runs on every food wake); concurrent calls share one run.
 */
export function syncFood({ now = new Date() }: { now?: Date } = {}): Promise<FoodSyncResult> {
  if (foodRun) return foodRun;
  foodRun = runSyncFood(now).finally(() => {
    foodRun = null;
  });
  return foodRun;
}

async function runSyncFood(now: Date): Promise<FoodSyncResult> {
  if (!(await isConnected()) || !(await nutritionEnabled())) return { skipped: "off", foodUpdated: [], errors: [] };
  const errors: string[] = [];
  let foodUpdated: string[] = [];
  try {
    foodUpdated = await syncFoodIn();
  } catch (e) {
    errors.push(`Food from Health: ${errorText(e)}`);
  }
  try {
    const failed = await syncFoodOut(now);
    if (failed) errors.push(`Couldn't save ${failed} food entr${failed === 1 ? "y" : "ies"} to Health`);
  } catch (e) {
    errors.push(`Food to Health: ${errorText(e)}`);
  }
  return { foodUpdated, errors };
}

/** Record errors from a food-only (background) sync; a later full sync clears them. */
export async function recordSyncErrors(errors: string[]): Promise<void> {
  if (errors.length) await setSyncError(errors.join(" · "));
}
const IMPORT_CHUNK = 500;
const FEED_LIMIT = 500;
const MIRRORED_MAX = 1000;

/**
 * Other apps' nutrition in: read every nutrient and food correlation since the
 * last anchors (first time: the last 14 days), group into entries, push in one
 * idempotent call, then advance the anchors. Returns the dates that changed.
 */
async function syncFoodIn(): Promise<string[]> {
  const anchors = JSON.parse((await AsyncStorage.getItem(K_NUTRITION_ANCHORS)) ?? "{}") as Record<string, string>;
  const since = localDate(isoAddDays(todayISO(), -(FOOD_BACKFILL_DAYS - 1)));
  const [corr, ...perType] = await Promise.all([
    hk.foodCorrelations(anchors.food, since),
    ...NUTRIENT_KEYS.map((k) => hk.nutritionSamples(k, anchors[k], since)),
  ]);
  const entries = groupNutrition(
    perType.flatMap((r) => r.items),
    corr.items,
    BUNDLE_ID,
  );
  const deleted = [...new Set([...corr.deleted, ...perType.flatMap((r) => r.deleted)])];
  const dates = new Set<string>();
  const post = async (chunk: HealthFoodImport[], gone: string[]) => {
    const res = await api.post<{ dates: string[] }>("/api/food/entries/import", { entries: chunk, deleted: gone });
    for (const d of res.dates) dates.add(d);
  };
  if (entries.length || deleted.length) {
    for (let i = 0; i < Math.max(entries.length, 1); i += IMPORT_CHUNK) {
      await post(entries.slice(i, i + IMPORT_CHUNK), i === 0 ? deleted : []);
    }
  }
  const next: Record<string, string> = { food: corr.anchor };
  NUTRIENT_KEYS.forEach((k, i) => (next[k] = perType[i].anchor));
  await AsyncStorage.setItem(K_NUTRITION_ANCHORS, JSON.stringify(next));
  return [...dates].sort();
}

type Mirrored = Record<string, string>;

async function readMirrored(): Promise<Mirrored> {
  try {
    return JSON.parse((await AsyncStorage.getItem(K_FOOD_MIRRORED)) ?? "{}") as Mirrored;
  } catch {
    return {};
  }
}

async function noteMirrored(id: string, version: string): Promise<void> {
  const map = await readMirrored();
  delete map[id];
  map[id] = version;
  const keys = Object.keys(map);
  for (const k of keys.slice(0, Math.max(0, keys.length - MIRRORED_MAX))) delete map[k];
  await AsyncStorage.setItem(K_FOOD_MIRRORED, JSON.stringify(map));
}

/** Bring Health in line with one entry: clear its earlier samples, then write it (or not). */
async function applyFoodWrite(entry: FoodEntry, mirrored: Mirrored): Promise<boolean> {
  const decision = decideFoodWrite(entry);
  if (decision.action === "none") return false;
  const version = decision.action === "delete" ? "deleted" : entry.updated_at;
  if (mirrored[entry.id] === version) return false;
  if (decision.action === "delete" && mirrored[entry.id] == null && !entry.deleted_at && !entry.dismissed_at) {
    // Never written (no nutrients): nothing to remove.
    return false;
  }
  await hk.deleteFood(entry.id);
  if (decision.action === "write") {
    await hk.saveFood(entry.id, entry.name, new Date(entry.logged_at), Date.now(), decision.samples);
  }
  await noteMirrored(entry.id, version);
  return true;
}

/**
 * Cadence entries out: everything changed since the cursor (first time: the
 * last 14 days), so offline-queued, Eva and web entries reach Health too.
 * Each entry is best-effort; returns how many failed.
 */
async function syncFoodOut(now: Date): Promise<number> {
  let cursor =
    (await AsyncStorage.getItem(K_FOOD_OUT_CURSOR)) ??
    new Date(now.getTime() - FOOD_BACKFILL_DAYS * 86_400_000).toISOString();
  let failed = 0;
  for (let page = 0; page < 20; page++) {
    const res = await api.get<{ entries: FoodEntry[]; next: string | null }>(
      `/api/food/entries?updated_since=${encodeURIComponent(cursor)}&limit=${FEED_LIMIT}`,
    );
    const mirrored = await readMirrored();
    for (const e of res.entries) {
      try {
        await applyFoodWrite(e, mirrored);
      } catch {
        failed += 1;
      }
    }
    if (res.next) {
      cursor = res.next;
      await AsyncStorage.setItem(K_FOOD_OUT_CURSOR, cursor);
    }
    if (res.entries.length < FEED_LIMIT) break;
  }
  return failed;
}

async function foodSyncOn(): Promise<boolean> {
  return (await isConnected()) && (await nutritionEnabled());
}

/**
 * Right after the app saves or edits an entry, write it to Health (an edit
 * replaces the earlier samples). Best-effort: Health never fails the save, and
 * the next sync's catch-up retries anything missed.
 */
export async function mirrorFoodToHealth(entry: FoodEntry): Promise<void> {
  try {
    if (!(await foodSyncOn())) return;
    await applyFoodWrite(entry, await readMirrored());
  } catch {
    /* retried by syncFoodOut */
  }
}

/** After the app deletes an entry, remove its samples from Health. Best-effort. */
export async function removeFoodFromHealth(entryId: string): Promise<void> {
  try {
    if (!(await foodSyncOn())) return;
    await hk.deleteFood(entryId);
    await noteMirrored(entryId, "deleted");
  } catch {
    /* retried by syncFoodOut */
  }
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
