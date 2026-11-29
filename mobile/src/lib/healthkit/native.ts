/**
 * Thin wrapper over @kingstinct/react-native-healthkit that returns plain
 * objects (see mapping.ts). Everything HealthKit-specific lives here so the
 * rest of the app (and the tests) never touch the native module.
 */
import { Platform } from "react-native";
import {
  deleteObjects,
  getBiologicalSex,
  getDateOfBirth,
  getMostRecentQuantitySample,
  isHealthDataAvailable,
  queryCategorySamples,
  queryCorrelationSamples,
  queryQuantitySamples,
  queryStatisticsCollectionForQuantity,
  queryWorkoutSamples,
  requestAuthorization,
  saveWorkoutSample,
} from "@kingstinct/react-native-healthkit";

import type { HealthMetrics } from "../types";
import { isoOf } from "../format";
import type {
  PlainBloodPressure,
  PlainDailySum,
  PlainInterval,
  PlainQuantity,
  PlainSleep,
  PlainStandHour,
  PlainWorkout,
} from "./mapping";
import { metricsForIos, type QuantityMetric } from "./catalog";
import { toHealthMetrics } from "./mapping";

type WorkoutProxy = Awaited<ReturnType<typeof queryWorkoutSamples>>[number];

// Apple rejects authorization requests for correlation types (NSInvalidArgumentException);
// permission for blood-pressure correlations comes from the systolic + diastolic types.
// Never add HKCorrelationTypeIdentifier* (that includes Food) to these lists.
const BASE_READ = [
  "HKQuantityTypeIdentifierBodyMass",
  "HKQuantityTypeIdentifierBloodPressureSystolic",
  "HKQuantityTypeIdentifierBloodPressureDiastolic",
  "HKCategoryTypeIdentifierSleepAnalysis",
  "HKWorkoutTypeIdentifier",
  "HKQuantityTypeIdentifierHeartRate",
  "HKQuantityTypeIdentifierHeartRateVariabilitySDNN",
  "HKQuantityTypeIdentifierActiveEnergyBurned",
  "HKQuantityTypeIdentifierHeight",
  "HKCharacteristicTypeIdentifierDateOfBirth",
  "HKCharacteristicTypeIdentifierBiologicalSex",
  // Daily activity (ASC-73)
  "HKQuantityTypeIdentifierStepCount",
  "HKQuantityTypeIdentifierDistanceWalkingRunning",
  "HKQuantityTypeIdentifierAppleExerciseTime",
  "HKCategoryTypeIdentifierAppleStandHour",
  "HKCategoryTypeIdentifierMindfulSession",
] as const;

export function iosMajor(): number {
  const v = Platform.Version;
  return typeof v === "string" ? parseInt(v, 10) || 0 : Number(v) || 0;
}

/** Everything Cadence reads on a given iOS version: the base set + the metric catalog. */
export function readTypes(ios: number = iosMajor()): string[] {
  return [...new Set<string>([...BASE_READ, ...metricsForIos(ios).map((m) => m.id)])];
}

/** All types on the newest iOS (for tests/docs). */
export const READ: readonly string[] = readTypes(99);

export const SHARE = ["HKWorkoutTypeIdentifier", "HKQuantityTypeIdentifierActiveEnergyBurned"] as const;

/**
 * Bump when READ/SHARE gain types: the app re-asks once on next sync so
 * existing users see Apple's sheet for just the new types.
 * 2 = daily activity (ASC-73), 3 = full metric catalog.
 */
export const PERMISSIONS_VERSION = 3;

export function available(): boolean {
  if (Platform.OS !== "ios") return false;
  try {
    return isHealthDataAvailable();
  } catch {
    return false;
  }
}

/** Shows Apple's permission sheet (only the first time per type). */
export async function requestPermissions(): Promise<boolean> {
  if (!available()) return false;
  // The library types these as identifier unions; catalog ids are checked at compile time.
  return requestAuthorization({ toRead: readTypes() as never, toShare: SHARE });
}

const range = (start: Date, end: Date) => ({ date: { startDate: start, endDate: end } });

export async function bodyMassKg(start: Date, end: Date): Promise<PlainQuantity[]> {
  const rows = await queryQuantitySamples("HKQuantityTypeIdentifierBodyMass", {
    filter: range(start, end),
    limit: 0,
    unit: "kg",
  });
  return rows.map((r) => ({ startDate: r.startDate, endDate: r.endDate, quantity: r.quantity }));
}

export async function bloodPressure(start: Date, end: Date): Promise<PlainBloodPressure[]> {
  const rows = await queryCorrelationSamples("HKCorrelationTypeIdentifierBloodPressure", {
    filter: range(start, end),
    limit: 0,
  });
  const out: PlainBloodPressure[] = [];
  for (const c of rows) {
    let systolic: number | undefined;
    let diastolic: number | undefined;
    for (const o of c.objects) {
      if ("quantityType" in o) {
        if (o.quantityType === "HKQuantityTypeIdentifierBloodPressureSystolic") systolic = o.quantity;
        if (o.quantityType === "HKQuantityTypeIdentifierBloodPressureDiastolic") diastolic = o.quantity;
      }
    }
    if (systolic != null && diastolic != null) {
      out.push({ startDate: c.startDate, endDate: c.endDate, systolic, diastolic });
    }
  }
  return out;
}

export async function sleep(start: Date, end: Date): Promise<PlainSleep[]> {
  const rows = await queryCategorySamples("HKCategoryTypeIdentifierSleepAnalysis", {
    filter: range(start, end),
    limit: 0,
  });
  return rows.map((r) => ({ startDate: r.startDate, endDate: r.endDate, value: Number(r.value) }));
}

function plainWorkout(w: WorkoutProxy): PlainWorkout {
  return {
    uuid: w.uuid,
    activityType: Number(w.workoutActivityType),
    startDate: w.startDate,
    endDate: w.endDate,
    durationSeconds: w.duration?.quantity ?? (w.endDate.getTime() - w.startDate.getTime()) / 1000,
    sourceBundleId: w.sourceRevision?.source?.bundleIdentifier ?? "",
    sourceName: w.sourceRevision?.source?.name ?? "",
    energyKcal: w.totalEnergyBurned?.quantity ?? null,
  };
}

export async function workouts(start: Date, end: Date): Promise<PlainWorkout[]> {
  const rows = await queryWorkoutSamples({ filter: range(start, end), limit: 0, ascending: true });
  return rows.map((w) => {
    const plain = plainWorkout(w);
    w.dispose?.();
    return plain;
  });
}

/**
 * Per-local-day statistics for one catalog metric from `start` (a local
 * midnight) to `end`: one PlainDailySum per (day, metric key). HealthKit's
 * statistics queries de-duplicate overlapping sources (iPhone + Watch).
 */
export async function dailyStatistics(metric: QuantityMetric, start: Date, end: Date): Promise<(PlainDailySum & { key: string })[]> {
  const options = Object.keys(metric.stats) as (keyof QuantityMetric["stats"])[];
  const rows = await queryStatisticsCollectionForQuantity(
    metric.id,
    options,
    start,
    { day: 1 },
    { filter: range(start, end), unit: metric.hkUnit as never },
  );
  const pick = {
    cumulativeSum: (r: (typeof rows)[number]) => r.sumQuantity,
    discreteAverage: (r: (typeof rows)[number]) => r.averageQuantity,
    discreteMin: (r: (typeof rows)[number]) => r.minimumQuantity,
    discreteMax: (r: (typeof rows)[number]) => r.maximumQuantity,
    mostRecent: (r: (typeof rows)[number]) => r.mostRecentQuantity,
    duration: (r: (typeof rows)[number]) => r.duration,
  } as const;
  const out: (PlainDailySum & { key: string })[] = [];
  for (const r of rows) {
    if (!r.startDate) continue;
    for (const opt of options) {
      const q = pick[opt](r);
      if (q && Number.isFinite(q.quantity)) out.push({ date: isoOf(r.startDate), key: metric.stats[opt]!, value: q.quantity });
    }
  }
  return out;
}

export async function mindfulSessions(start: Date, end: Date): Promise<PlainInterval[]> {
  const rows = await queryCategorySamples("HKCategoryTypeIdentifierMindfulSession", {
    filter: range(start, end),
    limit: 0,
  });
  return rows.map((r) => ({ startDate: r.startDate, endDate: r.endDate }));
}

export async function standHours(start: Date, end: Date): Promise<PlainStandHour[]> {
  const rows = await queryCategorySamples("HKCategoryTypeIdentifierAppleStandHour", {
    filter: range(start, end),
    limit: 0,
  });
  return rows.map((r) => ({ startDate: r.startDate, value: Number(r.value) }));
}

/** Heart rate / energy for a workout, plus HRV if a sample falls in its window. */
export async function workoutMetrics(uuid: string): Promise<HealthMetrics> {
  const [w] = await queryWorkoutSamples({ filter: { uuid }, limit: 1 });
  if (!w) return toHealthMetrics({});
  try {
    const hr = await w.getStatistic("HKQuantityTypeIdentifierHeartRate", "count/min");
    const energy =
      w.totalEnergyBurned?.quantity ??
      (await w.getStatistic("HKQuantityTypeIdentifierActiveEnergyBurned", "kcal"))?.sumQuantity?.quantity;
    const hrv = await queryQuantitySamples("HKQuantityTypeIdentifierHeartRateVariabilitySDNN", {
      filter: range(w.startDate, w.endDate),
      limit: 0,
      unit: "ms",
    });
    const hrvMs = hrv.length ? hrv.reduce((a, s) => a + s.quantity, 0) / hrv.length : null;
    return toHealthMetrics({
      avgHr: hr?.averageQuantity?.quantity,
      maxHr: hr?.maximumQuantity?.quantity,
      energyKcal: energy,
      hrvMs,
    });
  } finally {
    w.dispose?.();
  }
}

export async function saveWorkout(
  activityType: number,
  start: Date,
  end: Date,
  logId: string,
): Promise<string> {
  const w = await saveWorkoutSample(activityType, [], start, end, undefined, {
    HKExternalUUID: logId,
    CadenceLogId: logId,
  });
  const uuid = w.uuid;
  w.dispose?.();
  return uuid;
}

export async function deleteWorkout(uuid: string): Promise<void> {
  await deleteObjects("HKWorkoutTypeIdentifier", { uuid });
}

/** Height (cm), birth date and sex, if permitted. Used to enrich the profile later. */
export async function characteristics(): Promise<{ heightCm: number | null; birthDate: Date | null; sex: number | null }> {
  const safe = async <T,>(fn: () => Promise<T> | T): Promise<T | null> => {
    try {
      return (await fn()) ?? null;
    } catch {
      return null;
    }
  };
  const height = await safe(() => getMostRecentQuantitySample("HKQuantityTypeIdentifierHeight", "cm"));
  return {
    heightCm: height?.quantity ?? null,
    birthDate: (await safe(() => getDateOfBirth())) as Date | null,
    sex: (await safe(() => getBiologicalSex())) as number | null,
  };
}
