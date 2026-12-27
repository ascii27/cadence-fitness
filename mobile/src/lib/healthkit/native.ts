/**
 * Thin wrapper over @kingstinct/react-native-healthkit that returns plain
 * objects (see mapping.ts). Everything HealthKit-specific lives here so the
 * rest of the app (and the tests) never touch the native module.
 */
import { Platform } from "react-native";
import {
  clearBackgroundTypes,
  configureBackgroundTypes,
  deleteObjects,
  getBiologicalSex,
  getDateOfBirth,
  getMostRecentQuantitySample,
  isHealthDataAvailable,
  queryCategorySamples,
  queryCorrelationSamples,
  queryCorrelationSamplesWithAnchor,
  queryQuantitySamples,
  queryQuantitySamplesWithAnchor,
  queryStatisticsCollectionForQuantity,
  queryWorkoutSamples,
  requestAuthorization,
  saveCorrelationSample,
  saveQuantitySample,
  saveWorkoutSample,
  subscribeToChanges,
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
import {
  CADENCE_ENTRY_KEY,
  NUTRITION_TYPE_IDS,
  NUTRITION_TYPES,
  syncIdentifier,
  type FoodSampleSpec,
  type PlainFoodCorrelation,
  type PlainNutritionSample,
} from "./nutrition";
import type { NutrientKey } from "../food/types";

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

/**
 * Everything Cadence reads on a given iOS version: the base set + the metric
 * catalog, plus nutrition (ASC-86) once the user turned food sync on.
 */
export function readTypes(ios: number = iosMajor(), nutrition = false): string[] {
  return [
    ...new Set<string>([...BASE_READ, ...metricsForIos(ios).map((m) => m.id), ...(nutrition ? NUTRITION_TYPE_IDS : [])]),
  ];
}

/** All types on the newest iOS (for tests/docs). */
export const READ: readonly string[] = readTypes(99, true);

export const SHARE = ["HKWorkoutTypeIdentifier", "HKQuantityTypeIdentifierActiveEnergyBurned"] as const;

/** Written for weigh-ins from a connected scale (ASC-230). */
export const SCALE_SHARE = [
  "HKQuantityTypeIdentifierBodyMass",
  "HKQuantityTypeIdentifierBodyFatPercentage",
  "HKQuantityTypeIdentifierLeanBodyMass",
] as const;

/** Written for readings from the blood pressure cuff (ASC-231). */
export const CUFF_SHARE = [
  "HKQuantityTypeIdentifierBloodPressureSystolic",
  "HKQuantityTypeIdentifierBloodPressureDiastolic",
  "HKQuantityTypeIdentifierHeartRate",
] as const;

export interface PermissionOptions {
  /** Food, once the user turned food sync on (ASC-86). */
  nutrition?: boolean;
  /** Body measurements, once the user connected a scale (ASC-230). */
  scale?: boolean;
  /** Blood pressure and pulse, once the user measured with the cuff (ASC-231). */
  cuff?: boolean;
}

export function shareTypes({ nutrition = false, scale = false, cuff = false }: PermissionOptions = {}): string[] {
  return [...SHARE, ...(nutrition ? NUTRITION_TYPE_IDS : []), ...(scale ? SCALE_SHARE : []), ...(cuff ? CUFF_SHARE : [])];
}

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
export async function requestPermissions(opts: PermissionOptions = {}): Promise<boolean> {
  if (!available()) return false;
  // The library types these as identifier unions; catalog ids are checked at compile time.
  return requestAuthorization({
    toRead: readTypes(iosMajor(), opts.nutrition) as never,
    toShare: shareTypes(opts) as never,
  });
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
      const pulse = (c.metadata as Meta)?.[CUFF_PULSE_KEY];
      out.push({ startDate: c.startDate, endDate: c.endDate, systolic, diastolic, ...(typeof pulse === "number" ? { pulse } : {}) });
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

/**
 * Write one weigh-in; null values weren't measured. Samples carry a sync
 * identifier and a rising version, so saving it again replaces, never adds.
 */
export async function saveBodyMeasurements(m: {
  key: string;
  at: Date;
  weightKg: number | null;
  bodyFatPct: number | null;
  leanMassKg: number | null;
}): Promise<void> {
  const samples = [
    { id: SCALE_SHARE[0], unit: "kg", value: m.weightKg, part: "weight" },
    // HealthKit percentages are fractions: 26% is 0.26.
    { id: SCALE_SHARE[1], unit: "%", value: m.bodyFatPct == null ? null : m.bodyFatPct / 100, part: "fat" },
    { id: SCALE_SHARE[2], unit: "kg", value: m.leanMassKg, part: "lean" },
  ];
  for (const s of samples) {
    if (s.value == null) continue;
    const saved = await saveQuantitySample(s.id, s.unit as never, s.value, m.at, m.at, {
      HKMetadataKeySyncIdentifier: `cadence.scale.${m.key}.${s.part}`,
      HKMetadataKeySyncVersion: Date.now(),
    } as never);
    if (!saved) throw new Error(`Apple Health didn't save the ${s.part}`);
  }
}

/** On our own blood pressure samples: the pulse measured with them. */
const CUFF_PULSE_KEY = "CadencePulse";

/**
 * Write one cuff reading, replacing it if saved again (see above). Throws if
 * the blood pressure isn't saved; a refused heart rate sample is only reported.
 */
export async function saveBloodPressure(r: {
  key: string;
  at: Date;
  systolic: number;
  diastolic: number;
  pulse: number | null;
}): Promise<{ pulseSaved: boolean }> {
  const tag = (part: string) => ({
    HKMetadataKeySyncIdentifier: `cadence.cuff.${r.key}.${part}`,
    HKMetadataKeySyncVersion: Date.now(),
  });
  const sample = (id: (typeof CUFF_SHARE)[number], quantity: number, part: string) => ({
    quantityType: id as never,
    unit: "mmHg",
    quantity,
    startDate: r.at,
    endDate: r.at,
    metadata: tag(part),
  });
  const saved = await saveCorrelationSample(
    "HKCorrelationTypeIdentifierBloodPressure",
    [sample(CUFF_SHARE[0], r.systolic, "systolic"), sample(CUFF_SHARE[1], r.diastolic, "diastolic")],
    r.at,
    r.at,
    { ...tag("bp"), ...(r.pulse == null ? {} : { [CUFF_PULSE_KEY]: r.pulse }) },
  );
  if (!saved) throw new Error("Apple Health didn't save the blood pressure");
  if (r.pulse == null) return { pulseSaved: true };
  try {
    return { pulseSaved: !!(await saveQuantitySample(CUFF_SHARE[2], "count/min", r.pulse, r.at, r.at, tag("pulse") as never)) };
  } catch {
    return { pulseSaved: false };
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

// ---- Nutrition (ASC-86) ----
type Meta = Record<string, unknown> | undefined;
const metaString = (m: Meta, key: string): string | null => {
  const v = m?.[key];
  return typeof v === "string" && v ? v : null;
};

interface RawSample {
  uuid: string;
  quantity: number;
  startDate: Date;
  endDate: Date;
  quantityType?: string;
  sourceRevision?: { source?: { bundleIdentifier?: string; name?: string } };
  metadata?: unknown;
}

const KEY_FOR_TYPE = Object.fromEntries(
  (Object.entries(NUTRITION_TYPES) as [NutrientKey, { id: string }][]).map(([k, t]) => [t.id, k]),
) as Record<string, NutrientKey>;

function plainNutrition(r: RawSample, key: NutrientKey): PlainNutritionSample {
  const meta = r.metadata as Meta;
  return {
    uuid: r.uuid,
    key,
    value: r.quantity,
    startDate: r.startDate,
    endDate: r.endDate,
    sourceBundleId: r.sourceRevision?.source?.bundleIdentifier ?? "",
    sourceName: r.sourceRevision?.source?.name ?? "",
    foodName: metaString(meta, "HKMetadataKeyFoodType"),
    cadenceId: metaString(meta, CADENCE_ENTRY_KEY),
  };
}

export interface AnchoredResult<T> {
  items: T[];
  deleted: string[];
  anchor: string;
}

/**
 * New and deleted samples of one nutrient since `anchor`. Without an anchor
 * (first sync) only samples from `since` on are read.
 */
export async function nutritionSamples(key: NutrientKey, anchor: string | undefined, since: Date): Promise<AnchoredResult<PlainNutritionSample>> {
  const t = NUTRITION_TYPES[key];
  const res = await queryQuantitySamplesWithAnchor(t.id as never, {
    anchor,
    limit: 0,
    unit: t.unit as never,
    ...(anchor ? {} : { filter: { date: { startDate: since } } }),
  });
  return {
    items: res.samples.map((r) => plainNutrition(r as unknown as RawSample, key)),
    deleted: res.deletedSamples.map((d) => d.uuid),
    anchor: res.newAnchor,
  };
}

/** New and deleted food correlations (one per food, from apps that write them). */
export async function foodCorrelations(anchor: string | undefined, since: Date): Promise<AnchoredResult<PlainFoodCorrelation>> {
  const res = await queryCorrelationSamplesWithAnchor("HKCorrelationTypeIdentifierFood", {
    anchor,
    limit: 0,
    ...(anchor ? {} : { filter: { date: { startDate: since } } }),
  });
  const items = res.correlations.map((c): PlainFoodCorrelation => {
    const meta = c.metadata as Meta;
    const samples: PlainNutritionSample[] = [];
    for (const o of c.objects) {
      if (!("quantityType" in o)) continue;
      const key = KEY_FOR_TYPE[o.quantityType];
      if (!key) continue;
      // Correlation members come back in HealthKit's unit; convert the ones we use.
      samples.push(plainNutrition({ ...(o as unknown as RawSample), quantity: inUnit(o.quantity, o.unit, NUTRITION_TYPES[key].unit) }, key));
    }
    return {
      uuid: c.uuid,
      startDate: c.startDate,
      endDate: c.endDate,
      sourceBundleId: c.sourceRevision?.source?.bundleIdentifier ?? "",
      sourceName: c.sourceRevision?.source?.name ?? "",
      foodName: metaString(meta, "HKMetadataKeyFoodType"),
      cadenceId: metaString(meta, CADENCE_ENTRY_KEY),
      samples,
    };
  });
  return { items, deleted: res.deletedSamples.map((d) => d.uuid), anchor: res.newAnchor };
}

const UNIT_FACTORS: Record<string, number> = { kcal: 1, Cal: 1, kJ: 1 / 4.184, cal: 0.001, g: 1, mg: 0.001, mcg: 0.000001, kg: 1000 };

/** Convert between the energy units or the mass units HealthKit may report. */
export function inUnit(value: number, from: string, to: string): number {
  if (from === to) return value;
  const f = UNIT_FACTORS[from];
  const t = UNIT_FACTORS[to];
  if (f == null || t == null) return value;
  return (value * f) / t;
}

/**
 * Write one Cadence entry as a food correlation. Every sample is tagged with
 * the entry id and a sync identifier + version, so a later write for the same
 * entry replaces rather than adds (and our own samples are skipped on read).
 */
export async function saveFood(entryId: string, name: string, at: Date, version: number, samples: FoodSampleSpec[]): Promise<void> {
  const tag = (part: string) => ({
    [CADENCE_ENTRY_KEY]: entryId,
    HKMetadataKeyFoodType: name,
    HKMetadataKeySyncIdentifier: syncIdentifier(entryId, part),
    HKMetadataKeySyncVersion: version,
  });
  await saveCorrelationSample(
    "HKCorrelationTypeIdentifierFood",
    samples.map((s) => ({
      quantityType: s.id as never,
      unit: s.unit,
      quantity: s.value,
      startDate: at,
      endDate: at,
      metadata: tag(s.key),
    })),
    at,
    at,
    tag("food"),
  );
}

/** Remove everything Cadence wrote for an entry (the correlation and its samples). */
export async function deleteFood(entryId: string): Promise<void> {
  // operatorType 4 = ComparisonPredicateOperator.equalTo
  const filter = { metadata: { withMetadataKey: CADENCE_ENTRY_KEY, operatorType: 4, value: entryId } } as never;
  const types = ["HKCorrelationTypeIdentifierFood", ...NUTRITION_TYPE_IDS];
  const results = await Promise.allSettled(types.map((t) => deleteObjects(t as never, filter)));
  const failed = results.find((r) => r.status === "rejected");
  if (failed) throw (failed as PromiseRejectedResult).reason;
}

// ---- Background delivery ----
// UpdateFrequency.immediate; iOS still caps some types (steps: hourly).
const IMMEDIATE = 1;

/**
 * Ask HealthKit to wake the app when any of these types change, even after
 * it was terminated. Persisted natively, so observers are registered at the
 * next launch before JS starts; events wait until JS subscribes.
 */
export async function configureBackground(types: string[]): Promise<boolean> {
  return configureBackgroundTypes(types, IMMEDIATE as never);
}

export async function clearBackground(): Promise<boolean> {
  return clearBackgroundTypes();
}

/** Called when a type changes (routed through the background observer once configured). */
export function onHealthChange(type: string, fn: () => void): { remove: () => void } {
  const sub = subscribeToChanges(type as never, () => fn());
  return { remove: () => void sub.remove() };
}
