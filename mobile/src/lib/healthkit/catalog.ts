/**
 * Catalog of Apple Health readings Cadence imports as daily metrics.
 *
 * Each quantity type is read once per sync with a per-day statistics query.
 * `stats` maps the HKStatistics option to the metric key it produces, so one
 * query can yield several metrics (e.g. heart rate avg/min/max). Units are the
 * library's canonical units; `scale` converts to the stored unit (e.g. HK
 * percentages are 0–1, stored 0–100).
 *
 * Adding a reading = one line here (and bump PERMISSIONS_VERSION in native.ts).
 * Keys are stable API identifiers: never rename one, add a new key instead.
 */
import type { QuantityTypeIdentifier, StatisticsOptions } from "@kingstinct/react-native-healthkit";

export type MetricGroup = "activity" | "heart" | "body" | "nutrition" | "sleep" | "mobility" | "other";

export interface QuantityMetric {
  id: QuantityTypeIdentifier;
  /** Canonical HK unit to query in. */
  hkUnit: string;
  stats: Partial<Record<StatisticsOptions, string>>;
  /** Stored unit (defaults to hkUnit). */
  unit?: string;
  /** Multiply HK values by this to get the stored unit. */
  scale?: number;
  group: MetricGroup;
  label: string;
  /** Minimum iOS major version for this type. */
  minIos?: number;
}

const sum = (key: string): QuantityMetric["stats"] => ({ cumulativeSum: key });
const avg = (key: string): QuantityMetric["stats"] => ({ discreteAverage: key });
const latest = (key: string): QuantityMetric["stats"] => ({ mostRecent: key });
const range3 = (key: string): QuantityMetric["stats"] => ({
  discreteAverage: `${key}_avg`,
  discreteMin: `${key}_min`,
  discreteMax: `${key}_max`,
});

// Nutrients HK reports in grams, stored in mg or mcg for readable numbers.
const mg = (id: QuantityTypeIdentifier, key: string, label: string): QuantityMetric => ({
  id, hkUnit: "g", unit: "mg", scale: 1000, stats: sum(key), group: "nutrition", label,
});
const mcg = (id: QuantityTypeIdentifier, key: string, label: string): QuantityMetric => ({
  id, hkUnit: "g", unit: "mcg", scale: 1_000_000, stats: sum(key), group: "nutrition", label,
});
const grams = (id: QuantityTypeIdentifier, key: string, label: string): QuantityMetric => ({
  id, hkUnit: "g", stats: sum(key), group: "nutrition", label,
});

export const QUANTITY_METRICS: readonly QuantityMetric[] = [
  // ---- Activity ----
  { id: "HKQuantityTypeIdentifierStepCount", hkUnit: "count", stats: sum("steps"), group: "activity", label: "Steps" },
  { id: "HKQuantityTypeIdentifierDistanceWalkingRunning", hkUnit: "m", stats: sum("distance_walking_running_m"), group: "activity", label: "Walking + running distance" },
  { id: "HKQuantityTypeIdentifierDistanceCycling", hkUnit: "m", stats: sum("distance_cycling_m"), group: "activity", label: "Cycling distance" },
  { id: "HKQuantityTypeIdentifierDistanceSwimming", hkUnit: "m", stats: sum("distance_swimming_m"), group: "activity", label: "Swimming distance" },
  { id: "HKQuantityTypeIdentifierDistanceWheelchair", hkUnit: "m", stats: sum("distance_wheelchair_m"), group: "activity", label: "Wheelchair distance" },
  { id: "HKQuantityTypeIdentifierDistanceDownhillSnowSports", hkUnit: "m", stats: sum("distance_snow_sports_m"), group: "activity", label: "Snow sports distance" },
  { id: "HKQuantityTypeIdentifierFlightsClimbed", hkUnit: "count", stats: sum("flights_climbed"), group: "activity", label: "Flights climbed" },
  { id: "HKQuantityTypeIdentifierAppleExerciseTime", hkUnit: "min", stats: sum("exercise_minutes"), group: "activity", label: "Exercise" },
  { id: "HKQuantityTypeIdentifierAppleMoveTime", hkUnit: "min", stats: sum("move_minutes"), group: "activity", label: "Move time" },
  { id: "HKQuantityTypeIdentifierAppleStandTime", hkUnit: "min", stats: sum("stand_minutes"), group: "activity", label: "Stand time" },
  { id: "HKQuantityTypeIdentifierActiveEnergyBurned", hkUnit: "kcal", stats: sum("active_energy_kcal"), group: "activity", label: "Active energy" },
  { id: "HKQuantityTypeIdentifierBasalEnergyBurned", hkUnit: "kcal", stats: sum("resting_energy_kcal"), group: "activity", label: "Resting energy" },
  { id: "HKQuantityTypeIdentifierPushCount", hkUnit: "count", stats: sum("wheelchair_pushes"), group: "activity", label: "Wheelchair pushes" },
  { id: "HKQuantityTypeIdentifierSwimmingStrokeCount", hkUnit: "count", stats: sum("swimming_strokes"), group: "activity", label: "Swimming strokes" },
  { id: "HKQuantityTypeIdentifierTimeInDaylight", hkUnit: "min", stats: sum("time_in_daylight_minutes"), group: "activity", label: "Time in daylight", minIos: 17 },
  { id: "HKQuantityTypeIdentifierPhysicalEffort", hkUnit: "kcal/(kg*hr)", unit: "MET", stats: avg("physical_effort_met"), group: "activity", label: "Physical effort", minIos: 17 },
  { id: "HKQuantityTypeIdentifierRunningSpeed", hkUnit: "m/s", stats: avg("running_speed_mps"), group: "activity", label: "Running speed", minIos: 16 },
  { id: "HKQuantityTypeIdentifierRunningPower", hkUnit: "W", stats: avg("running_power_w"), group: "activity", label: "Running power", minIos: 16 },
  { id: "HKQuantityTypeIdentifierRunningStrideLength", hkUnit: "m", stats: avg("running_stride_length_m"), group: "activity", label: "Running stride length", minIos: 16 },
  { id: "HKQuantityTypeIdentifierRunningVerticalOscillation", hkUnit: "cm", stats: avg("running_vertical_oscillation_cm"), group: "activity", label: "Vertical oscillation", minIos: 16 },
  { id: "HKQuantityTypeIdentifierRunningGroundContactTime", hkUnit: "ms", stats: avg("running_ground_contact_ms"), group: "activity", label: "Ground contact time", minIos: 16 },
  { id: "HKQuantityTypeIdentifierCyclingSpeed", hkUnit: "m/s", stats: avg("cycling_speed_mps"), group: "activity", label: "Cycling speed", minIos: 17 },
  { id: "HKQuantityTypeIdentifierCyclingPower", hkUnit: "W", stats: avg("cycling_power_w"), group: "activity", label: "Cycling power", minIos: 17 },
  { id: "HKQuantityTypeIdentifierCyclingCadence", hkUnit: "count/min", stats: avg("cycling_cadence_rpm"), group: "activity", label: "Cycling cadence", minIos: 17 },

  // ---- Heart & lungs ----
  { id: "HKQuantityTypeIdentifierHeartRate", hkUnit: "count/min", unit: "bpm", stats: range3("heart_rate_bpm"), group: "heart", label: "Heart rate" },
  { id: "HKQuantityTypeIdentifierRestingHeartRate", hkUnit: "count/min", unit: "bpm", stats: avg("resting_heart_rate_bpm"), group: "heart", label: "Resting heart rate" },
  { id: "HKQuantityTypeIdentifierWalkingHeartRateAverage", hkUnit: "count/min", unit: "bpm", stats: avg("walking_heart_rate_bpm"), group: "heart", label: "Walking heart rate average" },
  { id: "HKQuantityTypeIdentifierHeartRateVariabilitySDNN", hkUnit: "ms", stats: avg("hrv_sdnn_ms"), group: "heart", label: "Heart rate variability" },
  { id: "HKQuantityTypeIdentifierHeartRateRecoveryOneMinute", hkUnit: "count/min", unit: "bpm", stats: latest("heart_rate_recovery_bpm"), group: "heart", label: "Heart rate recovery", minIos: 16 },
  { id: "HKQuantityTypeIdentifierVO2Max", hkUnit: "ml/(kg*min)", stats: latest("vo2max"), group: "heart", label: "Cardio fitness (VO₂ max)" },
  { id: "HKQuantityTypeIdentifierOxygenSaturation", hkUnit: "%", scale: 100, stats: avg("oxygen_saturation_pct"), group: "heart", label: "Blood oxygen" },
  { id: "HKQuantityTypeIdentifierRespiratoryRate", hkUnit: "count/min", unit: "breaths/min", stats: avg("respiratory_rate"), group: "heart", label: "Respiratory rate" },
  { id: "HKQuantityTypeIdentifierAtrialFibrillationBurden", hkUnit: "%", scale: 100, stats: latest("afib_burden_pct"), group: "heart", label: "AFib history", minIos: 16 },
  { id: "HKQuantityTypeIdentifierBloodPressureSystolic", hkUnit: "mmHg", stats: avg("bp_systolic_mmhg"), group: "heart", label: "Blood pressure (systolic)" },
  { id: "HKQuantityTypeIdentifierBloodPressureDiastolic", hkUnit: "mmHg", stats: avg("bp_diastolic_mmhg"), group: "heart", label: "Blood pressure (diastolic)" },

  // ---- Body measurements ----
  { id: "HKQuantityTypeIdentifierBodyMass", hkUnit: "kg", stats: latest("weight_kg"), group: "body", label: "Weight" },
  { id: "HKQuantityTypeIdentifierBodyMassIndex", hkUnit: "count", unit: "BMI", stats: latest("bmi"), group: "body", label: "Body mass index" },
  { id: "HKQuantityTypeIdentifierBodyFatPercentage", hkUnit: "%", scale: 100, stats: latest("body_fat_pct"), group: "body", label: "Body fat" },
  { id: "HKQuantityTypeIdentifierLeanBodyMass", hkUnit: "kg", stats: latest("lean_body_mass_kg"), group: "body", label: "Lean body mass" },
  { id: "HKQuantityTypeIdentifierWaistCircumference", hkUnit: "m", unit: "cm", scale: 100, stats: latest("waist_cm"), group: "body", label: "Waist circumference" },
  { id: "HKQuantityTypeIdentifierHeight", hkUnit: "m", unit: "cm", scale: 100, stats: latest("height_cm"), group: "body", label: "Height" },
  { id: "HKQuantityTypeIdentifierBodyTemperature", hkUnit: "degC", stats: avg("body_temperature_c"), group: "body", label: "Body temperature" },
  { id: "HKQuantityTypeIdentifierAppleSleepingWristTemperature", hkUnit: "degC", stats: latest("sleeping_wrist_temperature_c"), group: "body", label: "Wrist temperature (sleep)", minIos: 16 },
  { id: "HKQuantityTypeIdentifierBloodGlucose", hkUnit: "mg/dL", stats: range3("blood_glucose_mgdl"), group: "body", label: "Blood glucose" },

  // ---- Mobility ----
  { id: "HKQuantityTypeIdentifierWalkingSpeed", hkUnit: "m/s", stats: avg("walking_speed_mps"), group: "mobility", label: "Walking speed" },
  { id: "HKQuantityTypeIdentifierWalkingStepLength", hkUnit: "m", unit: "cm", scale: 100, stats: avg("walking_step_length_cm"), group: "mobility", label: "Step length" },
  { id: "HKQuantityTypeIdentifierWalkingAsymmetryPercentage", hkUnit: "%", scale: 100, stats: avg("walking_asymmetry_pct"), group: "mobility", label: "Walking asymmetry" },
  { id: "HKQuantityTypeIdentifierWalkingDoubleSupportPercentage", hkUnit: "%", scale: 100, stats: avg("walking_double_support_pct"), group: "mobility", label: "Double support time" },
  { id: "HKQuantityTypeIdentifierStairAscentSpeed", hkUnit: "m/s", stats: avg("stair_ascent_speed_mps"), group: "mobility", label: "Stair speed: up" },
  { id: "HKQuantityTypeIdentifierStairDescentSpeed", hkUnit: "m/s", stats: avg("stair_descent_speed_mps"), group: "mobility", label: "Stair speed: down" },
  { id: "HKQuantityTypeIdentifierAppleWalkingSteadiness", hkUnit: "%", scale: 100, stats: latest("walking_steadiness_pct"), group: "mobility", label: "Walking steadiness" },
  { id: "HKQuantityTypeIdentifierSixMinuteWalkTestDistance", hkUnit: "m", stats: latest("six_minute_walk_m"), group: "mobility", label: "Six-minute walk" },

  // ---- Nutrition ----
  { id: "HKQuantityTypeIdentifierDietaryEnergyConsumed", hkUnit: "kcal", stats: sum("dietary_energy_kcal"), group: "nutrition", label: "Dietary energy" },
  grams("HKQuantityTypeIdentifierDietaryProtein", "protein_g", "Protein"),
  grams("HKQuantityTypeIdentifierDietaryCarbohydrates", "carbohydrates_g", "Carbohydrates"),
  grams("HKQuantityTypeIdentifierDietaryFatTotal", "fat_total_g", "Total fat"),
  grams("HKQuantityTypeIdentifierDietaryFatSaturated", "fat_saturated_g", "Saturated fat"),
  grams("HKQuantityTypeIdentifierDietaryFatMonounsaturated", "fat_monounsaturated_g", "Monounsaturated fat"),
  grams("HKQuantityTypeIdentifierDietaryFatPolyunsaturated", "fat_polyunsaturated_g", "Polyunsaturated fat"),
  grams("HKQuantityTypeIdentifierDietaryFiber", "fiber_g", "Fiber"),
  grams("HKQuantityTypeIdentifierDietarySugar", "sugar_g", "Sugar"),
  mg("HKQuantityTypeIdentifierDietaryCholesterol", "cholesterol_mg", "Cholesterol"),
  mg("HKQuantityTypeIdentifierDietarySodium", "sodium_mg", "Sodium"),
  mg("HKQuantityTypeIdentifierDietaryPotassium", "potassium_mg", "Potassium"),
  mg("HKQuantityTypeIdentifierDietaryCalcium", "calcium_mg", "Calcium"),
  mg("HKQuantityTypeIdentifierDietaryIron", "iron_mg", "Iron"),
  mg("HKQuantityTypeIdentifierDietaryMagnesium", "magnesium_mg", "Magnesium"),
  mg("HKQuantityTypeIdentifierDietaryPhosphorus", "phosphorus_mg", "Phosphorus"),
  mg("HKQuantityTypeIdentifierDietaryZinc", "zinc_mg", "Zinc"),
  mg("HKQuantityTypeIdentifierDietaryManganese", "manganese_mg", "Manganese"),
  mg("HKQuantityTypeIdentifierDietaryCopper", "copper_mg", "Copper"),
  mg("HKQuantityTypeIdentifierDietaryChloride", "chloride_mg", "Chloride"),
  mg("HKQuantityTypeIdentifierDietaryVitaminC", "vitamin_c_mg", "Vitamin C"),
  mg("HKQuantityTypeIdentifierDietaryVitaminE", "vitamin_e_mg", "Vitamin E"),
  mg("HKQuantityTypeIdentifierDietaryVitaminB6", "vitamin_b6_mg", "Vitamin B6"),
  mg("HKQuantityTypeIdentifierDietaryThiamin", "thiamin_mg", "Thiamin"),
  mg("HKQuantityTypeIdentifierDietaryRiboflavin", "riboflavin_mg", "Riboflavin"),
  mg("HKQuantityTypeIdentifierDietaryNiacin", "niacin_mg", "Niacin"),
  mg("HKQuantityTypeIdentifierDietaryPantothenicAcid", "pantothenic_acid_mg", "Pantothenic acid"),
  mg("HKQuantityTypeIdentifierDietaryCaffeine", "caffeine_mg", "Caffeine"),
  mcg("HKQuantityTypeIdentifierDietaryVitaminA", "vitamin_a_mcg", "Vitamin A"),
  mcg("HKQuantityTypeIdentifierDietaryVitaminD", "vitamin_d_mcg", "Vitamin D"),
  mcg("HKQuantityTypeIdentifierDietaryVitaminK", "vitamin_k_mcg", "Vitamin K"),
  mcg("HKQuantityTypeIdentifierDietaryVitaminB12", "vitamin_b12_mcg", "Vitamin B12"),
  mcg("HKQuantityTypeIdentifierDietaryFolate", "folate_mcg", "Folate"),
  mcg("HKQuantityTypeIdentifierDietaryBiotin", "biotin_mcg", "Biotin"),
  mcg("HKQuantityTypeIdentifierDietarySelenium", "selenium_mcg", "Selenium"),
  mcg("HKQuantityTypeIdentifierDietaryIodine", "iodine_mcg", "Iodine"),
  mcg("HKQuantityTypeIdentifierDietaryChromium", "chromium_mcg", "Chromium"),
  mcg("HKQuantityTypeIdentifierDietaryMolybdenum", "molybdenum_mcg", "Molybdenum"),
  { id: "HKQuantityTypeIdentifierDietaryWater", hkUnit: "mL", stats: sum("water_ml"), group: "nutrition", label: "Water" },
  { id: "HKQuantityTypeIdentifierNumberOfAlcoholicBeverages", hkUnit: "count", unit: "drinks", stats: sum("alcoholic_beverages"), group: "nutrition", label: "Alcoholic drinks" },

  // ---- Other ----
  { id: "HKQuantityTypeIdentifierEnvironmentalAudioExposure", hkUnit: "dBASPL", unit: "dB", stats: avg("environmental_audio_db"), group: "other", label: "Environmental sound" },
  { id: "HKQuantityTypeIdentifierHeadphoneAudioExposure", hkUnit: "dBASPL", unit: "dB", stats: avg("headphone_audio_db"), group: "other", label: "Headphone audio" },
  { id: "HKQuantityTypeIdentifierNumberOfTimesFallen", hkUnit: "count", unit: "falls", stats: sum("falls"), group: "other", label: "Falls" },
];

/** Sleep and mindfulness are category types, summarised in mapping.ts. */
export const SLEEP_METRICS: Record<string, string> = {
  sleep_in_bed_minutes: "In bed",
  sleep_asleep_minutes: "Asleep",
  sleep_core_minutes: "Core sleep",
  sleep_deep_minutes: "Deep sleep",
  sleep_rem_minutes: "REM sleep",
  sleep_awake_minutes: "Awake",
};
export const MINDFUL_METRIC = { key: "mindful_minutes", label: "Mindful minutes" } as const;

/** Types this device's iOS can read (newer types throw on older systems). */
export function metricsForIos(iosMajor: number): QuantityMetric[] {
  return QUANTITY_METRICS.filter((m) => (m.minIos ?? 0) <= iosMajor);
}

export interface MetricInfo {
  label: string;
  group: MetricGroup;
}

/** Label/group for every key (used by the Health tab readout). */
export const METRIC_INFO: Record<string, MetricInfo> = (() => {
  const out: Record<string, MetricInfo> = {};
  const suffix: Record<string, string> = { discreteAverage: "", discreteMin: " (min)", discreteMax: " (max)" };
  for (const m of QUANTITY_METRICS) {
    const entries = Object.entries(m.stats);
    for (const [opt, key] of entries) {
      out[key!] = { label: entries.length > 1 ? `${m.label}${suffix[opt] ?? ""}` : m.label, group: m.group };
    }
  }
  for (const [key, label] of Object.entries(SLEEP_METRICS)) out[key] = { label, group: "sleep" };
  out[MINDFUL_METRIC.key] = { label: MINDFUL_METRIC.label, group: "other" };
  return out;
})();
