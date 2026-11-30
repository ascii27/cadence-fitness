/** HealthKit background delivery (ASC-86): registration, routing a wake to the right sync. */
import AsyncStorage from "@react-native-async-storage/async-storage";

import {
  _resetBackground,
  backgroundTypes,
  disableBackgroundSync,
  enableBackgroundSync,
  FOOD_TRIGGER,
  handleChange,
  onBackgroundSync,
} from "@/lib/healthkit/background";
import * as native from "@/lib/healthkit/native";
import * as session from "@/lib/session";
import * as sync from "@/lib/healthkit/sync";

const removers: jest.Mock[] = [];
const handlers = new Map<string, () => void>();

jest.mock("@/lib/healthkit/native", () => ({
  available: jest.fn(() => true),
  configureBackground: jest.fn(async () => true),
  clearBackground: jest.fn(async () => true),
  onHealthChange: jest.fn(),
}));
jest.mock("@/lib/healthkit/sync", () => ({
  isConnected: jest.fn(async () => true),
  nutritionEnabled: jest.fn(async () => true),
  recordSyncErrors: jest.fn(async () => undefined),
  syncFood: jest.fn(async () => ({ foodUpdated: ["2026-11-28"], errors: [] })),
  syncHealth: jest.fn(async () => ({ updated: ["2026-11-28"], activityUpdated: [], metricsUpdated: [], foodUpdated: [], errors: [] })),
}));
jest.mock("@/lib/session", () => ({ loadToken: jest.fn(async () => "tok"), getToken: jest.fn(() => "tok") }));

const n = native as jest.Mocked<typeof native>;
const s = sync as jest.Mocked<typeof sync>;
const sess = session as jest.Mocked<typeof session>;

beforeEach(async () => {
  jest.clearAllMocks();
  _resetBackground();
  handlers.clear();
  removers.length = 0;
  await AsyncStorage.clear();
  s.isConnected.mockResolvedValue(true);
  s.nutritionEnabled.mockResolvedValue(true);
  sess.getToken.mockReturnValue("tok");
  n.onHealthChange.mockImplementation((type: string, fn: () => void) => {
    handlers.set(type, fn);
    const remove = jest.fn();
    removers.push(remove);
    return { remove };
  });
});

describe("registration", () => {
  it("watches food energy only when food sync is on", () => {
    expect(backgroundTypes(false)).not.toContain(FOOD_TRIGGER);
    expect(backgroundTypes(true)).toContain(FOOD_TRIGGER);
    expect(backgroundTypes(true)).toEqual(expect.arrayContaining(["HKQuantityTypeIdentifierStepCount", "HKWorkoutTypeIdentifier"]));
  });

  it("does nothing until Apple Health is connected", async () => {
    s.isConnected.mockResolvedValue(false);
    await enableBackgroundSync();
    expect(n.configureBackground).not.toHaveBeenCalled();
    expect(n.onHealthChange).not.toHaveBeenCalled();
  });

  it("configures HealthKit once and subscribes to each type", async () => {
    await enableBackgroundSync();
    expect(n.configureBackground).toHaveBeenCalledWith(backgroundTypes(true));
    expect([...handlers.keys()]).toEqual(backgroundTypes(true));

    await enableBackgroundSync(); // every foreground calls this
    expect(n.configureBackground).toHaveBeenCalledTimes(1);
    expect(n.onHealthChange).toHaveBeenCalledTimes(backgroundTypes(true).length);
  });

  it("reconfigures when food sync is turned on", async () => {
    s.nutritionEnabled.mockResolvedValue(false);
    await enableBackgroundSync();
    expect(handlers.has(FOOD_TRIGGER)).toBe(false);
    s.nutritionEnabled.mockResolvedValue(true);
    await enableBackgroundSync();
    expect(n.configureBackground).toHaveBeenLastCalledWith(backgroundTypes(true));
    expect(handlers.has(FOOD_TRIGGER)).toBe(true);
    expect(removers.slice(0, backgroundTypes(false).length).every((r) => r.mock.calls.length === 1)).toBe(true);
  });

  it("a registration failure never breaks the app", async () => {
    n.configureBackground.mockRejectedValueOnce(new Error("no entitlement"));
    await expect(enableBackgroundSync()).resolves.toBeUndefined();
  });

  it("sign-out stops background delivery", async () => {
    await enableBackgroundSync();
    await disableBackgroundSync();
    expect(n.clearBackground).toHaveBeenCalled();
    expect(removers.every((r) => r.mock.calls.length === 1)).toBe(true);
    // Signing in again registers afresh.
    await enableBackgroundSync();
    expect(n.configureBackground).toHaveBeenCalledTimes(2);
  });
});

describe("a wake", () => {
  it("food from another app runs the food sync only", async () => {
    const seen = jest.fn();
    onBackgroundSync(seen);
    await handleChange(FOOD_TRIGGER);
    expect(s.syncFood).toHaveBeenCalled();
    expect(s.syncHealth).not.toHaveBeenCalled();
    expect(seen).toHaveBeenCalledWith(expect.objectContaining({ foodUpdated: ["2026-11-28"] }));
  });

  it("other types run the normal sync without prompting for permissions", async () => {
    await handleChange("HKQuantityTypeIdentifierStepCount");
    expect(s.syncHealth).toHaveBeenCalledWith({ interactive: false });
    expect(s.syncFood).not.toHaveBeenCalled();
  });

  it("loads the token itself (a background launch hasn't rendered the app) and skips when signed out", async () => {
    sess.getToken.mockReturnValue(null);
    await handleChange(FOOD_TRIGGER);
    expect(sess.loadToken).toHaveBeenCalled();
    expect(s.syncFood).not.toHaveBeenCalled();
  });

  it("records food sync errors so Settings shows them", async () => {
    s.syncFood.mockResolvedValueOnce({ foodUpdated: [], errors: ["Food from Health: offline"] });
    await handleChange(FOOD_TRIGGER);
    expect(s.recordSyncErrors).toHaveBeenCalledWith(["Food from Health: offline"]);
  });

  it("never throws out of the observer callback", async () => {
    s.syncHealth.mockRejectedValueOnce(new Error("boom"));
    await expect(handleChange("HKWorkoutTypeIdentifier")).resolves.toBeUndefined();
  });

  it("subscriptions route to the handler", async () => {
    await enableBackgroundSync();
    handlers.get(FOOD_TRIGGER)!();
    await new Promise((r) => setImmediate(r));
    expect(s.syncFood).toHaveBeenCalled();
  });
});
