import { METRIC_INFO, QUANTITY_METRICS, metricsForIos } from "@/lib/healthkit/catalog";
import { READ, readTypes, SHARE } from "@/lib/healthkit/native";

// babel-jest hoists this above the import.
jest.mock("@kingstinct/react-native-healthkit", () => ({}));

describe("HealthKit permission request", () => {
  it("never asks for correlation types (Apple throws NSInvalidArgumentException)", () => {
    for (const t of [...READ, ...SHARE]) expect(t).not.toMatch(/^HKCorrelationType/);
  });

  it("reads daily activity types (ASC-73)", () => {
    expect(READ).toEqual(
      expect.arrayContaining([
        "HKQuantityTypeIdentifierStepCount",
        "HKQuantityTypeIdentifierDistanceWalkingRunning",
        "HKQuantityTypeIdentifierAppleExerciseTime",
        "HKQuantityTypeIdentifierActiveEnergyBurned",
        "HKCategoryTypeIdentifierAppleStandHour",
      ]),
    );
  });

  it("reads the readings Michael asked for (cardio fitness, resting/walking HR, nutrition, body)", () => {
    expect(READ).toEqual(
      expect.arrayContaining([
        "HKQuantityTypeIdentifierVO2Max",
        "HKQuantityTypeIdentifierRestingHeartRate",
        "HKQuantityTypeIdentifierWalkingHeartRateAverage",
        "HKQuantityTypeIdentifierDietaryEnergyConsumed",
        "HKQuantityTypeIdentifierDietaryProtein",
        "HKQuantityTypeIdentifierBodyFatPercentage",
        "HKCategoryTypeIdentifierSleepAnalysis",
      ]),
    );
  });

  it("only asks for types the device's iOS has", () => {
    expect(readTypes(15)).not.toContain("HKQuantityTypeIdentifierTimeInDaylight");
    expect(readTypes(17)).toContain("HKQuantityTypeIdentifierTimeInDaylight");
    expect(metricsForIos(15).every((m) => (m.minIos ?? 0) <= 15)).toBe(true);
  });

  it("has unique, stable metric keys with labels", () => {
    const keys = QUANTITY_METRICS.flatMap((m) => Object.values(m.stats));
    expect(new Set(keys).size).toBe(keys.length);
    for (const k of keys) {
      expect(k).toMatch(/^[a-z][a-z0-9_]{0,63}$/);
      expect(METRIC_INFO[k!]?.label).toBeTruthy();
    }
    expect(new Set(QUANTITY_METRICS.map((m) => m.id)).size).toBe(QUANTITY_METRICS.length);
  });

  it("covers blood pressure via its systolic and diastolic quantity types", () => {
    expect(READ).toEqual(
      expect.arrayContaining(["HKQuantityTypeIdentifierBloodPressureSystolic", "HKQuantityTypeIdentifierBloodPressureDiastolic"]),
    );
  });
});
