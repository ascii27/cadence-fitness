import { READ, SHARE } from "@/lib/healthkit/native";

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

  it("covers blood pressure via its systolic and diastolic quantity types", () => {
    expect(READ).toEqual(
      expect.arrayContaining(["HKQuantityTypeIdentifierBloodPressureSystolic", "HKQuantityTypeIdentifierBloodPressureDiastolic"]),
    );
  });
});
