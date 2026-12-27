import AsyncStorage from "@react-native-async-storage/async-storage";
import * as hk from "@kingstinct/react-native-healthkit";
import { Platform } from "react-native";

import { bloodPressure, saveBloodPressure } from "@/lib/healthkit/native";
import { buildVitalsImport } from "@/lib/healthkit/mapping";
import { connect } from "@/lib/healthkit/sync";

jest.mock("@kingstinct/react-native-healthkit", () => ({
  isHealthDataAvailable: jest.fn(() => true),
  requestAuthorization: jest.fn(async () => true),
  saveQuantitySample: jest.fn(async () => ({})),
  saveCorrelationSample: jest.fn(async () => ({})),
  queryCorrelationSamples: jest.fn(async () => []),
}));
jest.mock("@/lib/api", () => ({ api: { post: jest.fn() } }));

const SYS = "HKQuantityTypeIdentifierBloodPressureSystolic";
const DIA = "HKQuantityTypeIdentifierBloodPressureDiastolic";
const HR = "HKQuantityTypeIdentifierHeartRate";
const lastShare = () => (hk.requestAuthorization as jest.Mock).mock.calls.at(-1)[0].toShare as string[];
const at = new Date(2026, 6, 10, 8, 0);
const reading = { key: "K", at, systolic: 120, diastolic: 80, pulse: 72 };

beforeEach(async () => {
  jest.clearAllMocks();
  Platform.OS = "ios";
  await AsyncStorage.clear();
});

it("asks to write blood pressure only once the cuff is used, and remembers", async () => {
  await connect({ scale: true });
  expect(lastShare()).not.toContain(SYS);
  await connect({ cuff: true });
  expect(lastShare()).toEqual(expect.arrayContaining([SYS, DIA, HR]));
  await connect();
  expect(lastShare()).toEqual(expect.arrayContaining([SYS, DIA, HR]));
});

it("saves one blood pressure and one heart rate, tagged so a retry replaces them", async () => {
  await expect(saveBloodPressure(reading)).resolves.toEqual({ pulseSaved: true });
  const [type, samples, start, end, meta] = (hk.saveCorrelationSample as jest.Mock).mock.calls[0];
  expect([type, start, end]).toEqual(["HKCorrelationTypeIdentifierBloodPressure", at, at]);
  expect(samples).toMatchObject([
    { quantityType: SYS, unit: "mmHg", quantity: 120 },
    { quantityType: DIA, unit: "mmHg", quantity: 80 },
  ]);
  const pulse = (hk.saveQuantitySample as jest.Mock).mock.calls[0];
  expect(pulse.slice(0, 5)).toEqual([HR, "count/min", 72, at, at]);
  const ids = [meta, samples[0].metadata, samples[1].metadata, pulse[5]].map((m) => m.HKMetadataKeySyncIdentifier);
  expect(new Set(ids).size).toBe(4);
});

it("fails when the blood pressure isn't saved, but not over the pulse", async () => {
  (hk.saveCorrelationSample as jest.Mock).mockResolvedValueOnce(undefined);
  await expect(saveBloodPressure(reading)).rejects.toThrow(/Apple Health/);
  expect(hk.saveQuantitySample).not.toHaveBeenCalled();
  (hk.saveQuantitySample as jest.Mock).mockRejectedValueOnce(new Error("denied"));
  await expect(saveBloodPressure(reading)).resolves.toEqual({ pulseSaved: false });
});

it("brings the pulse back with the reading it belongs to", async () => {
  await saveBloodPressure(reading);
  const metadata = (hk.saveCorrelationSample as jest.Mock).mock.calls[0][4];
  const objects = [
    { quantityType: SYS, quantity: 120 },
    { quantityType: DIA, quantity: 80 },
  ];
  (hk.queryCorrelationSamples as jest.Mock).mockResolvedValueOnce([{ startDate: at, endDate: at, objects, metadata }]);
  const bp = await bloodPressure(at, at);
  expect(buildVitalsImport(["2026-07-10"], [], bp, [])).toEqual([{ entry_date: "2026-07-10", systolic: 120, diastolic: 80, pulse: 72 }]);
  // Another app's reading has no pulse to offer.
  (hk.queryCorrelationSamples as jest.Mock).mockResolvedValueOnce([{ startDate: at, endDate: at, objects }]);
  expect(buildVitalsImport(["2026-07-10"], [], await bloodPressure(at, at), [])).toEqual([{ entry_date: "2026-07-10", systolic: 120, diastolic: 80 }]);
});
