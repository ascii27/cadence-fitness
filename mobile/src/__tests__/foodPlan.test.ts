/** Planned meals from the Eva wallboard and the PFC goal split (ASC-89). */
import AsyncStorage from "@react-native-async-storage/async-storage";
import { QueryClient } from "@tanstack/react-query";

import {
  entryFromPlanned,
  goalGrams,
  plannedStatus,
  quickAddEntry,
  splitError,
  splitFromGrams,
  suggestTarget,
  tagSwap,
} from "@/lib/food/nutrition";
import { logEntries } from "@/lib/food/queries";
import { setSwap } from "@/lib/food/swap";
import type { PlannedMeal } from "@/lib/food/types";

jest.mock("@/lib/healthkit/sync", () => ({
  mirrorSessionToHealth: jest.fn(),
  mirrorFoodToHealth: jest.fn(async () => undefined),
  removeFoodFromHealth: jest.fn(async () => undefined),
}));
jest.mock("@/lib/api", () => {
  const actual = jest.requireActual("@/lib/api");
  return { ...actual, api: { get: jest.fn(), post: jest.fn(), patch: jest.fn(), put: jest.fn(), delete: jest.fn(), upload: jest.fn() } };
});
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { api } = require("@/lib/api") as { api: Record<string, jest.Mock> };

const DAY = "2026-12-02";
const oyakodon: PlannedMeal = {
  meal_id: "oyakodon",
  name: "Oyakodon",
  servings: 1.25,
  nutrition: { calories: 650.4, protein_g: 32, fat_g: 18, carbs_g: 85 },
  image_url: null,
};

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
  setSwap(null);
});

describe("goal split", () => {
  it("turns grams into whole percents that add up to 100", () => {
    expect(splitFromGrams(150, 60, 200)).toEqual({ protein_pct: 31, fat_pct: 28, carbs_pct: 41 });
    const s = splitFromGrams(123, 45, 67)!;
    expect(s.protein_pct + s.fat_pct + s.carbs_pct).toBe(100);
    expect(splitFromGrams(0, 0, 0)).toBeNull();
  });

  it("validates a split", () => {
    expect(splitError(null, null, null)).toBeNull();
    expect(splitError(36, 28, 36)).toBeNull();
    expect(splitError(36, 28, null)).toMatch(/together/);
    expect(splitError(36, 28, 35)).toMatch(/99/);
    expect(splitError(36.5, 27.5, 36)).toMatch(/whole/);
  });

  it("derives daily grams from calories and the split", () => {
    expect(goalGrams({ calories: 2200, protein_pct: 36, fat_pct: 28, carbs_pct: 36 })).toEqual({
      protein_g: 198, fat_g: 68, carbs_g: 198,
    });
    expect(goalGrams({ calories: 2200, protein_pct: null, fat_pct: null, carbs_pct: null })).toBeNull();
    expect(goalGrams(null)).toBeNull();
  });

  it("the suggestion comes with a split of its macros", () => {
    const s = suggestTarget({ weightKg: 75, heightCm: 178, ageYears: 40, sex: "male", activity: "light", goalWeightKg: 68 });
    expect(s.split.protein_pct + s.split.fat_pct + s.split.carbs_pct).toBe(100);
    expect(s.split).toEqual(splitFromGrams(s.protein_g, s.fat_g, s.carbs_g));
  });
});

describe("planned meals", () => {
  it("logs a planned meal as is, recording its meal_id", () => {
    const e = entryFromPlanned(oyakodon, "breakfast", DAY);
    expect(e).toMatchObject({
      name: "Oyakodon", meal: "breakfast", local_date: DAY, quantity: 1.25, serving_description: "1.25 servings",
      calories: 650, protein_g: 32, fat_g: 18, carbs_g: 85, source: "meal_plan", planned_meal_id: "oyakodon", unit_type: "count",
    });
    expect(() => entryFromPlanned({ ...oyakodon, nutrition: null }, "breakfast", DAY)).toThrow(/estimated/);
  });

  it("tags only entries for the swapped day and slot", () => {
    const swap = { date: DAY, meal: "dinner" as const, plannedMealId: "curry" };
    const [a, b, c] = tagSwap(
      [quickAddEntry({ calories: 500 }, "dinner", DAY), quickAddEntry({ calories: 100 }, "snack", DAY), quickAddEntry({ calories: 400 }, "dinner", "2026-12-03")],
      swap,
    );
    expect([a.planned_meal_id, b.planned_meal_id, c.planned_meal_id]).toEqual(["curry", undefined, undefined]);
    expect(tagSwap([a], null)).toEqual([a]);
  });

  it("tells open, logged and swapped apart", () => {
    const base = { deleted_at: null };
    expect(plannedStatus("oyakodon", [])).toEqual({ kind: "open" });
    expect(plannedStatus("oyakodon", [{ ...base, planned_meal_id: "oyakodon", source: "meal_plan", name: "Oyakodon" }])).toEqual({ kind: "logged" });
    expect(plannedStatus("oyakodon", [{ ...base, planned_meal_id: "oyakodon", source: "manual", name: "Ramen" }])).toEqual({
      kind: "swapped", names: ["Ramen"],
    });
    expect(plannedStatus("oyakodon", [{ ...base, planned_meal_id: "soba", source: "meal_plan", name: "Soba" }])).toEqual({ kind: "open" });
  });

  it("logEntries records the planned meal during a swap", async () => {
    const qc = new QueryClient();
    api.post.mockImplementation(async (_url: string, body: unknown) => body);
    setSwap({ date: DAY, meal: "lunch", plannedMealId: "soba" });
    await logEntries(qc, [quickAddEntry({ calories: 600, name: "Ramen" }, "lunch", DAY)]);
    expect(api.post.mock.calls[0][1]).toMatchObject({ name: "Ramen", planned_meal_id: "soba" });
    setSwap(null);
    await logEntries(qc, [quickAddEntry({ calories: 600, name: "Ramen" }, "lunch", DAY)]);
    expect(api.post.mock.calls[1][1].planned_meal_id).toBeUndefined();
  });
});
