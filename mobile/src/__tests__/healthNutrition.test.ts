import type { FoodEntry } from "@/lib/food/types";
import {
  decideFoodWrite,
  foodSamples,
  groupNutrition,
  isOwn,
  type PlainFoodCorrelation,
  type PlainNutritionSample,
} from "@/lib/healthkit/nutrition";

const BUNDLE = "com.ascii27.cadence";
const AT = new Date("2026-11-28T03:30:00Z");

const s = (over: Partial<PlainNutritionSample>): PlainNutritionSample => ({
  uuid: "S",
  key: "calories",
  value: 100,
  startDate: AT,
  endDate: AT,
  sourceBundleId: "com.myfitnesspal",
  sourceName: "MyFitnessPal",
  foodName: null,
  cadenceId: null,
  ...over,
});

const corr = (over: Partial<PlainFoodCorrelation>): PlainFoodCorrelation => ({
  uuid: "C",
  startDate: AT,
  endDate: AT,
  sourceBundleId: "com.myfitnesspal",
  sourceName: "MyFitnessPal",
  foodName: "Chicken salad",
  cadenceId: null,
  samples: [],
  ...over,
});

describe("own-source filter", () => {
  it("skips samples from this app and samples carrying the Cadence tag", () => {
    expect(isOwn(s({ sourceBundleId: BUNDLE }), BUNDLE)).toBe(true);
    expect(isOwn(s({ cadenceId: "E1" }), BUNDLE)).toBe(true);
    expect(isOwn(s({}), BUNDLE)).toBe(false);
  });

  it("never imports Cadence's own samples or correlations", () => {
    const own = [s({ uuid: "A", sourceBundleId: BUNDLE }), s({ uuid: "B", cadenceId: "E1", sourceBundleId: "com.other" })];
    const ownCorr = corr({ uuid: "C", sourceBundleId: BUNDLE, samples: [s({ uuid: "C1", sourceBundleId: BUNDLE })] });
    expect(groupNutrition(own, [ownCorr], BUNDLE)).toEqual([]);
  });

  it("skips a correlation whose samples carry our tag even if the source differs", () => {
    const c = corr({ samples: [s({ uuid: "C1", cadenceId: "E1" })] });
    expect(groupNutrition([], [c], BUNDLE)).toEqual([]);
  });
});

describe("grouping into entries", () => {
  it("makes one entry per food correlation, keyed on its UUID, and claims its samples", () => {
    const members = [
      s({ uuid: "C1", key: "calories", value: 420 }),
      s({ uuid: "C2", key: "protein_g", value: 35 }),
      s({ uuid: "C3", key: "sodium_mg", value: 640 }),
    ];
    const out = groupNutrition(members, [corr({ samples: members })], BUNDLE);
    expect(out).toEqual([
      {
        external_id: "C",
        logged_at: AT.toISOString(),
        name: "Chicken salad",
        source_name: "MyFitnessPal",
        calories: 420,
        protein_g: 35,
        sodium_mg: 640,
      },
    ]);
  });

  it("groups loose samples by source and start time, keyed on the energy sample", () => {
    const later = new Date(AT.getTime() + 3600_000);
    const out = groupNutrition(
      [
        s({ uuid: "P1", key: "protein_g", value: 20 }),
        s({ uuid: "Z9", key: "calories", value: 300 }),
        s({ uuid: "F1", key: "fat_g", value: 10 }),
        s({ uuid: "X1", key: "calories", value: 90, startDate: later, endDate: later }),
        s({ uuid: "L1", key: "calories", value: 50, sourceBundleId: "com.lose-it", sourceName: "Lose It!" }),
      ],
      [],
      BUNDLE,
    );
    expect(out.map((e) => [e.external_id, e.calories, e.protein_g, e.fat_g, e.source_name])).toEqual([
      ["L1", 50, undefined, undefined, "Lose It!"],
      ["Z9", 300, 20, 10, "MyFitnessPal"],
      ["X1", 90, undefined, undefined, "MyFitnessPal"],
    ]);
    expect(out[1].name).toBe("Food from MyFitnessPal");
  });

  it("gives an energy-only app a calories-only entry", () => {
    const [e] = groupNutrition([s({ uuid: "E", value: 150, foodName: "Banana" })], [], BUNDLE);
    expect(e).toEqual({ external_id: "E", logged_at: AT.toISOString(), name: "Banana", source_name: "MyFitnessPal", calories: 150 });
  });

  it("uses 0 kcal when an app wrote nutrients but no energy, keyed on the smallest UUID", () => {
    const [e] = groupNutrition([s({ uuid: "B", key: "protein_g", value: 25 }), s({ uuid: "A", key: "fiber_g", value: 3 })], [], BUNDLE);
    expect(e.external_id).toBe("A");
    expect(e.calories).toBe(0);
    expect(e.protein_g).toBe(25);
    expect(e.fiber_g).toBe(3);
  });

  it("drops negative or non-finite values", () => {
    expect(groupNutrition([s({ value: -1 }), s({ uuid: "N", value: NaN, startDate: new Date(0) })], [], BUNDLE)).toEqual([]);
  });

  it("keeps the key stable whatever order samples arrive in", () => {
    const a = [s({ uuid: "Q", key: "calories" }), s({ uuid: "A", key: "protein_g", value: 3 })];
    expect(groupNutrition(a, [], BUNDLE)[0].external_id).toBe(groupNutrition([...a].reverse(), [], BUNDLE)[0].external_id);
  });
});

const entry = (over: Partial<FoodEntry> = {}): FoodEntry =>
  ({
    id: "E1",
    name: "Oats",
    source: "manual",
    calories: 300,
    protein_g: 10,
    carbs_g: 50,
    fat_g: 0,
    sugar_g: null,
    fiber_g: 4,
    sodium_mg: null,
    deleted_at: null,
    dismissed_at: null,
    updated_at: "2026-11-28T00:00:00Z",
    logged_at: "2026-11-28T00:00:00Z",
    ...over,
  }) as FoodEntry;

describe("what Cadence writes", () => {
  it("writes every nutrient above zero with HealthKit units", () => {
    expect(foodSamples(entry())).toEqual([
      { key: "calories", id: "HKQuantityTypeIdentifierDietaryEnergyConsumed", unit: "kcal", value: 300 },
      { key: "protein_g", id: "HKQuantityTypeIdentifierDietaryProtein", unit: "g", value: 10 },
      { key: "carbs_g", id: "HKQuantityTypeIdentifierDietaryCarbohydrates", unit: "g", value: 50 },
      { key: "fiber_g", id: "HKQuantityTypeIdentifierDietaryFiber", unit: "g", value: 4 },
    ]);
    expect(foodSamples(entry({ sodium_mg: 500 })).at(-1)).toEqual({
      key: "sodium_mg", id: "HKQuantityTypeIdentifierDietarySodium", unit: "mg", value: 500,
    });
  });

  it("never writes imported entries back out, even edited ones", () => {
    expect(decideFoodWrite(entry({ source: "healthkit" }))).toEqual({ action: "none" });
    expect(decideFoodWrite(entry({ source: "healthkit", edited_at: "2026-11-28T01:00:00Z" }))).toEqual({ action: "none" });
  });

  it("waits for offline entries to reach the server", () => {
    expect(decideFoodWrite(entry({ pending: true }))).toEqual({ action: "none" });
  });

  it("removes deleted and dismissed entries", () => {
    expect(decideFoodWrite(entry({ deleted_at: "2026-11-28T01:00:00Z" }))).toEqual({ action: "delete" });
    expect(decideFoodWrite(entry({ dismissed_at: "2026-11-28T01:00:00Z" }))).toEqual({ action: "delete" });
  });

  it("removes an entry edited down to nothing", () => {
    expect(decideFoodWrite(entry({ calories: 0, protein_g: 0, carbs_g: 0, fiber_g: 0 }))).toEqual({ action: "delete" });
  });
});
