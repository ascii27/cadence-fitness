/** Food <-> Apple Health (ASC-86): import, write-back, edits, deletes. HealthKit is mocked. */
import AsyncStorage from "@react-native-async-storage/async-storage";

import { api } from "@/lib/api";
import type { FoodEntry } from "@/lib/food/types";
import * as native from "@/lib/healthkit/native";
import {
  clearHealthState,
  connect,
  mirrorFoodToHealth,
  nutritionEnabled,
  removeFoodFromHealth,
  syncFood,
  syncHealth,
} from "@/lib/healthkit/sync";

const anchored = (anchor: string, items: unknown[] = [], deleted: string[] = []) => ({ items, deleted, anchor }) as never;

jest.mock("@/lib/healthkit/native", () => ({
  available: jest.fn(() => true),
  requestPermissions: jest.fn(async () => true),
  bodyMassKg: jest.fn(async () => []),
  bloodPressure: jest.fn(async () => []),
  sleep: jest.fn(async () => []),
  workouts: jest.fn(async () => []),
  dailyStatistics: jest.fn(async () => []),
  mindfulSessions: jest.fn(async () => []),
  standHours: jest.fn(async () => []),
  iosMajor: jest.fn(() => 18),
  PERMISSIONS_VERSION: 3,
  nutritionSamples: jest.fn(async (key: string) => ({ items: [], deleted: [], anchor: `${key}-1` })),
  foodCorrelations: jest.fn(async () => ({ items: [], deleted: [], anchor: "food-1" })),
  saveFood: jest.fn(async () => undefined),
  deleteFood: jest.fn(async () => undefined),
}));
jest.mock("@/lib/api", () => ({
  api: {
    get: jest.fn(async () => ({ entries: [], next: null })),
    post: jest.fn(async () => ({ updated: [], dates: [] })),
    patch: jest.fn(async () => ({})),
  },
}));
jest.mock("@/lib/config", () => ({ BUNDLE_ID: "com.ascii27.cadence" }));
jest.mock("@/lib/format", () => ({
  ...jest.requireActual("@/lib/format"),
  todayISO: () => "2026-11-28",
}));

const n = native as jest.Mocked<typeof native>;
const a = api as jest.Mocked<typeof api>;
const AT = new Date("2026-11-28T03:30:00Z");

const sample = (uuid: string, key: string, value: number, over: object = {}) => ({
  uuid, key, value, startDate: AT, endDate: AT, sourceBundleId: "com.myfitnesspal", sourceName: "MyFitnessPal",
  foodName: null, cadenceId: null, ...over,
});

const entry = (over: Partial<FoodEntry> = {}): FoodEntry =>
  ({
    id: "E1", name: "Oats", source: "manual", meal: "breakfast", local_date: "2026-11-28",
    calories: 300, protein_g: 10, carbs_g: null, fat_g: null, sugar_g: null, fiber_g: null, sodium_mg: null,
    deleted_at: null, dismissed_at: null, logged_at: "2026-11-28T00:00:00Z", updated_at: "2026-11-28T00:00:00Z",
    ...over,
  }) as FoodEntry;

const importCalls = () => a.post.mock.calls.filter(([path]) => path === "/api/food/entries/import");

beforeEach(async () => {
  jest.clearAllMocks();
  n.nutritionSamples.mockImplementation(async (key) => anchored(`${key}-1`) as never);
  n.foodCorrelations.mockImplementation(async () => anchored("food-1") as never);
  a.post.mockImplementation(async () => ({ updated: [], dates: [] }) as never);
  a.get.mockImplementation(async () => ({ entries: [], next: null }) as never);
  await AsyncStorage.clear();
});

describe("opt-in", () => {
  it("does nothing with food until the user turns it on", async () => {
    await connect();
    expect(n.requestPermissions).toHaveBeenLastCalledWith({ nutrition: false, scale: false, cuff: false });
    await syncHealth({ force: true });
    expect(n.nutritionSamples).not.toHaveBeenCalled();
    expect(n.foodCorrelations).not.toHaveBeenCalled();
    expect(importCalls()).toHaveLength(0);
    await mirrorFoodToHealth(entry());
    expect(n.saveFood).not.toHaveBeenCalled();
  });

  it("asks for nutrition permissions when turned on, and keeps asking for them", async () => {
    await connect({ nutrition: true });
    expect(n.requestPermissions).toHaveBeenLastCalledWith({ nutrition: true, scale: false, cuff: false });
    expect(await nutritionEnabled()).toBe(true);
    await connect();
    expect(n.requestPermissions).toHaveBeenLastCalledWith({ nutrition: true, scale: false, cuff: false });
  });

  it("sign-out clears food sync state", async () => {
    await connect({ nutrition: true });
    await clearHealthState();
    expect(await nutritionEnabled()).toBe(false);
  });
});

describe("food in", () => {
  beforeEach(async () => {
    await connect({ nutrition: true });
  });

  it("imports other apps' food in one call and skips our own samples", async () => {
    n.nutritionSamples.mockImplementation(async (key) => {
      if (key === "calories") {
        return anchored("cal-1", [
          sample("MFP-E", "calories", 420),
          sample("MINE", "calories", 300, { sourceBundleId: "com.ascii27.cadence" }),
          sample("TAGGED", "calories", 300, { cadenceId: "E1", sourceBundleId: "com.other" }),
        ], ["GONE"]);
      }
      if (key === "protein_g") return anchored("pro-1", [sample("MFP-P", "protein_g", 35)]);
      return anchored(`${key}-1`);
    });
    a.post.mockImplementation(async (path: string) => (path === "/api/food/entries/import" ? { dates: ["2026-11-28"] } : { updated: [] }) as never);

    const res = await syncHealth({ force: true });
    expect(res.foodUpdated).toEqual(["2026-11-28"]);
    const calls = importCalls();
    expect(calls).toHaveLength(1);
    const body = calls[0][1] as { entries: { external_id: string; calories: number; protein_g?: number }[]; deleted: string[] };
    expect(body.entries).toEqual([expect.objectContaining({ external_id: "MFP-E", calories: 420, protein_g: 35 })]);
    expect(body.deleted).toEqual(["GONE"]);
  });

  it("backfills 14 days on the first sync, then reads from the saved anchors", async () => {
    await syncHealth({ force: true });
    const since = n.nutritionSamples.mock.calls[0][2] as Date;
    expect(since.getFullYear()).toBe(2026);
    expect(since.getMonth()).toBe(10);
    expect(since.getDate()).toBe(15);
    expect(n.nutritionSamples.mock.calls.every(([, anchor]) => anchor === undefined)).toBe(true);
    expect(n.foodCorrelations).toHaveBeenCalledWith(undefined, since);

    jest.clearAllMocks();
    await syncHealth({ force: true });
    expect(n.nutritionSamples).toHaveBeenCalledWith("calories", "calories-1", expect.any(Date));
    expect(n.foodCorrelations).toHaveBeenCalledWith("food-1", expect.any(Date));
  });

  it("groups a food correlation into one entry and doesn't double count its samples", async () => {
    const members = [sample("C1", "calories", 500), sample("C2", "fat_g", 20)];
    n.foodCorrelations.mockResolvedValueOnce(
      anchored("food-2", [{ uuid: "CORR", startDate: AT, endDate: AT, sourceBundleId: "com.myfitnesspal", sourceName: "MyFitnessPal", foodName: "Pizza", cadenceId: null, samples: members }]) as never,
    );
    n.nutritionSamples.mockImplementation(async (key) =>
      anchored(`${key}-1`, members.filter((m) => m.key === key)) as never,
    );
    await syncHealth({ force: true });
    const body = importCalls()[0][1] as { entries: unknown[] };
    expect(body.entries).toEqual([expect.objectContaining({ external_id: "CORR", name: "Pizza", calories: 500, fat_g: 20 })]);
  });

  it("keeps the anchors when the import fails, so the next sync retries", async () => {
    n.nutritionSamples.mockImplementation(async (key) =>
      (key === "calories" ? anchored("cal-NEW", [sample("X", "calories", 100)]) : anchored(`${key}-NEW`)) as never,
    );
    a.post.mockImplementation(async (path: string) => {
      if (path === "/api/food/entries/import") throw new Error("offline");
      return { updated: [] } as never;
    });
    const res = await syncHealth({ force: true });
    expect(res.errors.join()).toMatch(/Food from Health: offline/);

    a.post.mockImplementation(async () => ({ updated: [], dates: [] }) as never);
    n.nutritionSamples.mockClear();
    await syncHealth({ force: true });
    expect(n.nutritionSamples).toHaveBeenCalledWith("calories", undefined, expect.any(Date));
  });
});

describe("background runs", () => {
  it("a non-interactive sync never shows the permission sheet", async () => {
    await connect({ nutrition: true });
    await AsyncStorage.setItem("cadence.hk.permissions_version", "1"); // outdated: would re-ask
    n.requestPermissions.mockClear();
    await syncHealth({ force: true, interactive: false });
    expect(n.requestPermissions).not.toHaveBeenCalled();
    await syncHealth({ force: true });
    expect(n.requestPermissions).toHaveBeenCalledTimes(1);
  });

  it("concurrent syncs share one run", async () => {
    await connect({ nutrition: true });
    const [r1, r2] = [syncFood(), syncFood()];
    expect(r1).toBe(r2);
    await r1;
    expect(n.foodCorrelations).toHaveBeenCalledTimes(1);
    const [h1, h2] = [syncHealth({ force: true }), syncHealth({ force: true })];
    expect(h1).toBe(h2);
    await h1;
  });

  it("food sync is off until turned on", async () => {
    await connect();
    await expect(syncFood()).resolves.toEqual({ skipped: "off", foodUpdated: [], errors: [] });
  });
});

describe("food out", () => {
  beforeEach(async () => {
    await connect({ nutrition: true });
  });

  it("writes a saved entry tagged with its id", async () => {
    await mirrorFoodToHealth(entry());
    expect(n.deleteFood).toHaveBeenCalledWith("E1");
    expect(n.saveFood).toHaveBeenCalledWith("E1", "Oats", new Date("2026-11-28T00:00:00Z"), expect.any(Number), [
      expect.objectContaining({ key: "calories", value: 300 }),
      expect.objectContaining({ key: "protein_g", value: 10 }),
    ]);
  });

  it("an edit replaces the samples rather than adding to them", async () => {
    await mirrorFoodToHealth(entry());
    await mirrorFoodToHealth(entry({ calories: 450, protein_g: null, updated_at: "2026-11-28T01:00:00Z" }));
    expect(n.deleteFood).toHaveBeenCalledTimes(2);
    expect(n.saveFood).toHaveBeenCalledTimes(2);
    expect(n.deleteFood.mock.invocationCallOrder[1]).toBeLessThan(n.saveFood.mock.invocationCallOrder[1]);
    expect(n.saveFood.mock.calls[1][4]).toEqual([expect.objectContaining({ key: "calories", value: 450 })]);
    const [v1, v2] = n.saveFood.mock.calls.map((c) => c[3]);
    expect(v2).toBeGreaterThanOrEqual(v1);
  });

  it("doesn't rewrite a version already in Health", async () => {
    await mirrorFoodToHealth(entry());
    await mirrorFoodToHealth(entry());
    expect(n.saveFood).toHaveBeenCalledTimes(1);
  });

  it("delete removes the samples", async () => {
    await removeFoodFromHealth("E1");
    expect(n.deleteFood).toHaveBeenCalledWith("E1");
    expect(n.saveFood).not.toHaveBeenCalled();
  });

  it("never writes imported entries back out", async () => {
    await mirrorFoodToHealth(entry({ source: "healthkit" }));
    expect(n.deleteFood).not.toHaveBeenCalled();
    expect(n.saveFood).not.toHaveBeenCalled();
  });

  it("a Health failure never throws into the save", async () => {
    n.saveFood.mockRejectedValueOnce(new Error("denied"));
    await expect(mirrorFoodToHealth(entry())).resolves.toBeUndefined();
    // Not recorded as written, so the catch-up retries it.
    await mirrorFoodToHealth(entry());
    expect(n.saveFood).toHaveBeenCalledTimes(2);
  });

  it("catches up from the entries feed (offline, Eva and web entries), once per version", async () => {
    a.get.mockResolvedValue({
      entries: [
        entry({ id: "EVA", name: "Ramen", updated_at: "2026-11-28T02:00:00Z" }),
        entry({ id: "HK", source: "healthkit" }),
        entry({ id: "DEL", deleted_at: "2026-11-28T03:00:00Z", updated_at: "2026-11-28T03:00:00Z" }),
      ],
      next: "2026-11-28T03:00:00Z",
    } as never);
    await syncHealth({ force: true, now: new Date("2026-11-28T12:00:00Z") });
    expect(a.get.mock.calls[0][0]).toBe(
      `/api/food/entries?updated_since=${encodeURIComponent("2026-11-14T12:00:00.000Z")}&limit=500`,
    );
    expect(n.saveFood.mock.calls.map((c) => c[0])).toEqual(["EVA"]);
    expect(n.deleteFood.mock.calls.map((c) => c[0]).sort()).toEqual(["DEL", "EVA"]);

    jest.clearAllMocks();
    await syncHealth({ force: true, now: new Date("2026-11-28T12:30:00Z") });
    expect(a.get.mock.calls[0][0]).toContain(encodeURIComponent("2026-11-28T03:00:00Z"));
    expect(n.saveFood).not.toHaveBeenCalled();
    expect(n.deleteFood).not.toHaveBeenCalled();
  });

  it("reports entries it couldn't save to Health", async () => {
    a.get.mockResolvedValue({ entries: [entry()], next: "2026-11-28T00:00:00Z" } as never);
    n.saveFood.mockRejectedValueOnce(new Error("denied"));
    const res = await syncHealth({ force: true });
    expect(res.errors.join()).toMatch(/Couldn't save 1 food entry to Health/);
  });
});
