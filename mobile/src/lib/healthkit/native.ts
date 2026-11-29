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
  PlainQuantity,
  PlainSleep,
  PlainStandHour,
  PlainWorkout,
} from "./mapping";
import { toHealthMetrics } from "./mapping";

type WorkoutProxy = Awaited<ReturnType<typeof queryWorkoutSamples>>[number];

// Apple rejects authorization requests for correlation types (NSInvalidArgumentException);
// permission for blood-pressure correlations comes from the systolic + diastolic types.
export const READ = [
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
] as const;

/**
 * Bump when READ/SHARE gain types: the app re-asks once on next sync so
 * existing users see Apple's sheet for just the new types.
 */
export const PERMISSIONS_VERSION = 2;

export const SHARE = ["HKWorkoutTypeIdentifier", "HKQuantityTypeIdentifierActiveEnergyBurned"] as const;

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
  return requestAuthorization({ toRead: READ, toShare: SHARE });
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

type SumIdentifier =
  | "HKQuantityTypeIdentifierStepCount"
  | "HKQuantityTypeIdentifierDistanceWalkingRunning"
  | "HKQuantityTypeIdentifierAppleExerciseTime"
  | "HKQuantityTypeIdentifierActiveEnergyBurned";

const SUM_UNITS: Record<SumIdentifier, string> = {
  HKQuantityTypeIdentifierStepCount: "count",
  HKQuantityTypeIdentifierDistanceWalkingRunning: "m",
  HKQuantityTypeIdentifierAppleExerciseTime: "min",
  HKQuantityTypeIdentifierActiveEnergyBurned: "kcal",
};

/**
 * Per-local-day sums from `start` (a local midnight) to `end`. HealthKit's
 * statistics query de-duplicates overlapping sources (iPhone + Watch steps).
 */
export async function dailySums(identifier: SumIdentifier, start: Date, end: Date): Promise<PlainDailySum[]> {
  const rows = await queryStatisticsCollectionForQuantity(
    identifier,
    ["cumulativeSum"],
    start,
    { day: 1 },
    // Unit strings are typed per identifier; the map above holds valid ones.
    { filter: range(start, end), unit: SUM_UNITS[identifier] as never },
  );
  return rows
    .filter((r) => r.startDate && r.sumQuantity)
    .map((r) => ({ date: isoOf(r.startDate!), value: r.sumQuantity!.quantity }));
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
