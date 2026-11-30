/**
 * Nutrition <-> Apple Health (ASC-86), the pure part: which HealthKit types map
 * to which nutrient, how other apps' samples become food entries, and what
 * Cadence writes for one of its own entries. native.ts does the HealthKit calls,
 * sync.ts the orchestration.
 */
import type { FoodEntry, NutrientKey } from "../food/types";
import { NUTRIENT_KEYS } from "../food/types";

export const NUTRITION_TYPES: Record<NutrientKey, { id: string; unit: string }> = {
  calories: { id: "HKQuantityTypeIdentifierDietaryEnergyConsumed", unit: "kcal" },
  protein_g: { id: "HKQuantityTypeIdentifierDietaryProtein", unit: "g" },
  carbs_g: { id: "HKQuantityTypeIdentifierDietaryCarbohydrates", unit: "g" },
  fat_g: { id: "HKQuantityTypeIdentifierDietaryFatTotal", unit: "g" },
  sugar_g: { id: "HKQuantityTypeIdentifierDietarySugar", unit: "g" },
  fiber_g: { id: "HKQuantityTypeIdentifierDietaryFiber", unit: "g" },
  sodium_mg: { id: "HKQuantityTypeIdentifierDietarySodium", unit: "mg" },
};

export const NUTRITION_TYPE_IDS: string[] = NUTRIENT_KEYS.map((k) => NUTRITION_TYPES[k].id);

/** Metadata key on every sample Cadence writes: the food entry id. */
export const CADENCE_ENTRY_KEY = "CadenceFoodEntryId";
export const syncIdentifier = (entryId: string, part = "food") => `cadence-food:${entryId}:${part}`;

export interface PlainNutritionSample {
  uuid: string;
  key: NutrientKey;
  value: number;
  startDate: Date;
  endDate: Date;
  sourceBundleId: string;
  sourceName: string;
  /** HKMetadataKeyFoodType, when the writing app set one. */
  foodName: string | null;
  /** Set on samples Cadence wrote. */
  cadenceId: string | null;
}

export interface PlainFoodCorrelation {
  uuid: string;
  startDate: Date;
  endDate: Date;
  sourceBundleId: string;
  sourceName: string;
  foodName: string | null;
  cadenceId: string | null;
  samples: PlainNutritionSample[];
}

/** One entry for POST /api/food/entries/import. */
export interface HealthFoodImport {
  external_id: string;
  logged_at: string;
  name: string;
  source_name: string | null;
  calories: number;
  protein_g?: number | null;
  carbs_g?: number | null;
  fat_g?: number | null;
  sugar_g?: number | null;
  fiber_g?: number | null;
  sodium_mg?: number | null;
}

/** Cadence's own samples come back on read: skip them by source and by our metadata tag. */
export function isOwn(s: { sourceBundleId: string; cadenceId: string | null }, bundleId: string): boolean {
  return s.cadenceId != null || s.sourceBundleId === bundleId;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

function toImport(
  externalId: string,
  at: Date,
  sourceName: string,
  foodName: string | null,
  samples: PlainNutritionSample[],
): HealthFoodImport | null {
  const sums: Partial<Record<NutrientKey, number>> = {};
  for (const s of samples) {
    if (!Number.isFinite(s.value) || s.value < 0) continue;
    sums[s.key] = (sums[s.key] ?? 0) + s.value;
  }
  if (!Object.keys(sums).length) return null;
  const names = [...new Set(samples.map((s) => s.foodName).filter((n): n is string => !!n?.trim()))];
  const name = foodName?.trim() || (names.length === 1 ? names[0].trim() : null) || (sourceName ? `Food from ${sourceName}` : "Food");
  const out: HealthFoodImport = {
    external_id: externalId,
    logged_at: at.toISOString(),
    name: name.slice(0, 200),
    source_name: sourceName ? sourceName.slice(0, 100) : null,
    calories: r2(sums.calories ?? 0),
  };
  for (const k of NUTRIENT_KEYS) if (k !== "calories" && sums[k] != null) out[k] = r2(sums[k]!);
  return out;
}

/**
 * Turn other apps' nutrition into food entries. A food correlation is one entry
 * (keyed on its UUID). Loose samples are grouped by source + start time (keyed
 * on the energy sample's UUID, else the smallest UUID, so the key is stable).
 * An app that only writes energy gives a calories-only entry.
 */
export function groupNutrition(
  samples: readonly PlainNutritionSample[],
  correlations: readonly PlainFoodCorrelation[],
  bundleId: string,
): HealthFoodImport[] {
  const out: HealthFoodImport[] = [];
  const claimed = new Set<string>();
  for (const c of correlations) {
    for (const s of c.samples) claimed.add(s.uuid);
    if (isOwn(c, bundleId) || c.samples.some((s) => isOwn(s, bundleId))) continue;
    const entry = toImport(c.uuid, c.startDate, c.sourceName, c.foodName, c.samples);
    if (entry) out.push(entry);
  }
  const groups = new Map<string, PlainNutritionSample[]>();
  for (const s of samples) {
    if (claimed.has(s.uuid) || isOwn(s, bundleId)) continue;
    const key = `${s.sourceBundleId}|${s.startDate.getTime()}`;
    const list = groups.get(key);
    if (list) list.push(s);
    else groups.set(key, [s]);
  }
  for (const list of groups.values()) {
    const energy = list.filter((s) => s.key === "calories").map((s) => s.uuid).sort();
    const id = energy[0] ?? list.map((s) => s.uuid).sort()[0];
    const entry = toImport(id, list[0].startDate, list[0].sourceName, null, list);
    if (entry) out.push(entry);
  }
  return out.sort((a, b) => a.logged_at.localeCompare(b.logged_at) || a.external_id.localeCompare(b.external_id));
}

export interface FoodSampleSpec {
  key: NutrientKey;
  id: string;
  unit: string;
  value: number;
}

/** The quantity samples for one Cadence entry: every nutrient it has above zero. */
export function foodSamples(entry: Pick<FoodEntry, NutrientKey>): FoodSampleSpec[] {
  const out: FoodSampleSpec[] = [];
  for (const k of NUTRIENT_KEYS) {
    const v = entry[k];
    if (v != null && Number.isFinite(v) && v > 0) out.push({ key: k, ...NUTRITION_TYPES[k], value: v });
  }
  return out;
}

export type FoodWrite =
  | { action: "none" }
  | { action: "delete" }
  | { action: "write"; samples: FoodSampleSpec[] };

/**
 * What Health should hold for an entry. Imports are never written back out
 * (that would double count). Deleted or dismissed entries are removed. Writes
 * always clear the entry's earlier samples first, so an edit replaces them.
 */
export function decideFoodWrite(
  entry: Pick<FoodEntry, NutrientKey | "source" | "deleted_at"> & { dismissed_at?: string | null; pending?: boolean },
): FoodWrite {
  if (entry.source === "healthkit" || entry.pending) return { action: "none" };
  if (entry.deleted_at || entry.dismissed_at) return { action: "delete" };
  const samples = foodSamples(entry);
  return samples.length ? { action: "write", samples } : { action: "delete" };
}
