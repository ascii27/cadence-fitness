/**
 * Apple Health sync orchestration: vitals in, workouts in (for the Log
 * screen), sessions out. Sync state lives in AsyncStorage and is cleared on
 * sign-out.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";

import { api } from "../api";
import { BUNDLE_ID } from "../config";
import { isoAddDays, localDate, todayISO } from "../format";
import type { LogPatch, SessionLog, VitalsImportResult } from "../types";
import {
  buildVitalsImport,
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

export const SYNC_DEBOUNCE_MS = 10 * 60 * 1000;

export async function isConnected(): Promise<boolean> {
  return hk.available() && (await AsyncStorage.getItem(K_CONNECTED)) === "1";
}

/** Ask for permissions (onboarding / Settings) and remember the user opted in. */
export async function connect(): Promise<boolean> {
  if (!hk.available()) return false;
  const ok = await hk.requestPermissions();
  if (ok) await AsyncStorage.setItem(K_CONNECTED, "1");
  return ok;
}

export async function lastSyncAt(): Promise<Date | null> {
  const v = await AsyncStorage.getItem(K_LAST_AT);
  return v ? new Date(Number(v)) : null;
}

export async function clearHealthState(): Promise<void> {
  await AsyncStorage.multiRemove([K_CONNECTED, K_LAST_DATE, K_LAST_AT]);
}

export interface VitalsSyncResult {
  skipped?: "not_connected" | "debounced";
  updated: string[];
}

/** Read vitals from Health and merge them into Cadence (manual values win server-side). */
export async function syncVitals({ force = false, now = new Date() } = {}): Promise<VitalsSyncResult> {
  if (!(await isConnected())) return { skipped: "not_connected", updated: [] };
  const last = await lastSyncAt();
  if (!force && last && now.getTime() - last.getTime() < SYNC_DEBOUNCE_MS) {
    return { skipped: "debounced", updated: [] };
  }

  const today = todayISO();
  const lastDate = await AsyncStorage.getItem(K_LAST_DATE);
  const dates = syncDates(lastDate, today);
  // Sleep for the first morning starts the evening before.
  const start = localDate(isoAddDays(dates[0], -1));
  const end = now;

  const [weights, bp, sleep] = await Promise.all([
    hk.bodyMassKg(start, end),
    hk.bloodPressure(start, end),
    hk.sleep(start, end),
  ]);
  const entries = buildVitalsImport(dates, weights, bp, sleep);
  let updated: string[] = [];
  if (entries.length) {
    const res = await api.post<VitalsImportResult>("/api/vitals/import", { entries });
    updated = res.updated;
  }
  await AsyncStorage.multiSet([
    [K_LAST_DATE, today],
    [K_LAST_AT, String(now.getTime())],
  ]);
  return { updated };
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
