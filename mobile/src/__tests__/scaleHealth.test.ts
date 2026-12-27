import AsyncStorage from "@react-native-async-storage/async-storage";
import * as hk from "@kingstinct/react-native-healthkit";
import { Platform } from "react-native";

import { saveBodyMeasurements } from "@/lib/healthkit/native";
import { connect, syncHealth, syncHealthNow } from "@/lib/healthkit/sync";

jest.mock("@kingstinct/react-native-healthkit", () => ({
  isHealthDataAvailable: jest.fn(() => true),
  requestAuthorization: jest.fn(async () => true),
  saveQuantitySample: jest.fn(async () => ({})),
  queryQuantitySamples: jest.fn(async () => []),
  queryCorrelationSamples: jest.fn(async () => []),
  queryCategorySamples: jest.fn(async () => []),
  queryWorkoutSamples: jest.fn(async () => []),
  queryStatisticsCollectionForQuantity: jest.fn(async () => []),
}));
jest.mock("@/lib/api", () => ({ api: { post: jest.fn(async () => ({ updated: [] })) } }));

const ask = hk.requestAuthorization as jest.Mock;
const save = hk.saveQuantitySample as jest.Mock;
const lastShare = () => ask.mock.calls.at(-1)[0].toShare as string[];
const BODY = ["HKQuantityTypeIdentifierBodyMass", "HKQuantityTypeIdentifierBodyFatPercentage", "HKQuantityTypeIdentifierLeanBodyMass"];

beforeEach(async () => {
  jest.clearAllMocks();
  save.mockResolvedValue({});
  Platform.OS = "ios";
  await AsyncStorage.clear();
});

describe("permission to write weight", () => {
  it("is only requested once a scale is connected", async () => {
    await connect();
    for (const t of BODY) expect(lastShare()).not.toContain(t);
    await connect({ scale: true });
    expect(lastShare()).toEqual(expect.arrayContaining(BODY));
  });

  it("stays in later requests", async () => {
    await connect({ scale: true });
    await connect({ nutrition: true });
    expect(lastShare()).toEqual(expect.arrayContaining(BODY));
    await AsyncStorage.setItem("cadence.hk.permissions_version", "1");
    ask.mockClear();
    await syncHealth({ force: true });
    expect(lastShare()).toEqual(expect.arrayContaining(BODY));
  });
});

describe("saving a weigh-in", () => {
  const at = new Date(1_800_000_000_000);

  it("writes body fat as a fraction, tagged so a retry replaces it", async () => {
    await saveBodyMeasurements({ key: "K", at, weightKg: 80, bodyFatPct: 26, leanMassKg: 59.2 });
    expect(save.mock.calls.map((c) => c.slice(0, 5))).toEqual([
      [BODY[0], "kg", 80, at, at],
      [BODY[1], "%", 0.26, at, at],
      [BODY[2], "kg", 59.2, at, at],
    ]);
    const ids = save.mock.calls.map((c) => c[5].HKMetadataKeySyncIdentifier);
    expect(new Set(ids).size).toBe(3);
    expect(save.mock.calls[0][5].HKMetadataKeySyncVersion).toBeGreaterThan(1_700_000_000_000);
  });

  it("writes only what was measured", async () => {
    await saveBodyMeasurements({ key: "K", at, weightKg: 80, bodyFatPct: null, leanMassKg: null });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("fails loudly when Health saves nothing", async () => {
    save.mockResolvedValueOnce(undefined);
    await expect(saveBodyMeasurements({ key: "K", at, weightKg: 80, bodyFatPct: null, leanMassKg: null })).rejects.toThrow(/Apple Health/);
  });
});

it("syncHealthNow runs again after a sync already in progress, which may have missed the new sample", async () => {
  await connect();
  const reads = () => (hk.queryQuantitySamples as jest.Mock).mock.calls.filter((c) => c[0] === BODY[0]).length;
  const running = syncHealth({ force: true });
  await syncHealthNow();
  await running;
  expect(reads()).toBe(2);
});
