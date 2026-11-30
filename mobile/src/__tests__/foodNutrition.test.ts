import {
  ageFrom,
  customFoodFromForm,
  entriesFromSavedMeal,
  entryFromItem,
  labelToCustomFood,
  quickAddEntry,
  scaleNutrients,
  suggestTarget,
} from "@/lib/food/nutrition";
import type { FoodItem, LabelEstimate, SavedMeal } from "@/lib/food/types";

const banana: FoodItem = {
  kind: "catalog", ref: "catalog:1", name: "Banana, raw", unit_type: "mass", basis_quantity: 100,
  serving_quantity: 118, serving_description: "1 medium", calories: 89, protein_g: 1.1, carbs_g: 22.8, fat_g: 0.3, sodium_mg: 1,
};

describe("quick add", () => {
  it("builds a calories-only entry with an id", () => {
    const e = quickAddEntry({ calories: 249.6 }, "snack", "2026-11-30");
    expect(e).toMatchObject({ name: "Quick add", calories: 250, meal: "snack", source: "quick_add", local_date: "2026-11-30", protein_g: null });
    expect(e.id).toMatch(/^fe_[A-Za-z0-9]{8,}/);
  });

  it("keeps an optional name and macros", () => {
    const e = quickAddEntry({ calories: 400, name: " Bento ", protein_g: 20, carbs_g: 50, fat_g: 12 }, "lunch", "2026-11-30");
    expect(e).toMatchObject({ name: "Bento", protein_g: 20, carbs_g: 50, fat_g: 12 });
  });

  it("rejects missing calories", () => {
    expect(() => quickAddEntry({ calories: NaN }, "lunch", "2026-11-30")).toThrow();
  });
});

describe("serving math", () => {
  it("scales per-basis nutrients", () => {
    expect(scaleNutrients(banana, 100, 118)).toMatchObject({ calories: 105, carbs_g: 26.9, sugar_g: null });
  });

  it("entry from a catalog food carries the amount and ref", () => {
    const e = entryFromItem(banana, 236, "breakfast", "2026-11-30");
    expect(e).toMatchObject({ quantity: 236, calories: 210, source: "database", food_ref: "catalog:1", serving_description: "2 × 1 medium" });
  });

  it("saved meal copies are independent entries with fresh ids", () => {
    const meal: SavedMeal = {
      id: "m1", name: "Usual", has_photo: false, created_at: "", updated_at: "", totals: {} as never,
      items: [{ name: "Natto", unit_type: "count", quantity: 1, serving_description: "1 pack", calories: 90 }],
    };
    const [a] = entriesFromSavedMeal(meal, "dinner", "2026-11-29");
    const [b] = entriesFromSavedMeal(meal, "dinner", "2026-11-29");
    expect(a).toMatchObject({ meal: "dinner", local_date: "2026-11-29", calories: 90, external_id: "meal:m1" });
    expect(a.id).not.toEqual(b.id);
  });
});

describe("label → custom food", () => {
  const label: LabelEstimate = {
    mode: "label", name: "Wafer", brand: "Meiji", basis: "per_package", basis_amount: 45, basis_unit: "g",
    serving_description: "1 bag (45 g)", calories: 245, protein_g: 3, carbs_g: 27, fat_g: 13, sugar_g: 18, fiber_g: null,
    sodium_mg: 39, salt_g: 0.1, confidence: 0.9, estimates_used_today: 1, daily_limit: 30,
  };

  it("keeps a per-package basis in grams", () => {
    expect(labelToCustomFood(label)).toMatchObject({ unit_type: "mass", basis_quantity: 45, serving_quantity: 45, source: "label_scan", sodium_mg: 39 });
  });

  it("per 100 g and per serving without weight", () => {
    expect(labelToCustomFood({ ...label, basis: "per_100g" })).toMatchObject({ unit_type: "mass", basis_quantity: 100 });
    expect(labelToCustomFood({ ...label, basis: "per_100ml" })).toMatchObject({ unit_type: "volume", basis_quantity: 100 });
    expect(labelToCustomFood({ ...label, basis: "per_serving", basis_amount: null })).toMatchObject({ unit_type: "count", basis_quantity: 1 });
  });

  it("custom food form", () => {
    expect(customFoodFromForm({ name: "Bar", basis: "serving", servingDescription: "1 bar", servingGrams: 40, calories: 200 }))
      .toMatchObject({ unit_type: "mass", basis_quantity: 40, serving_quantity: 40, serving_description: "1 bar" });
    expect(customFoodFromForm({ name: "Bar", basis: "serving", calories: 200 }))
      .toMatchObject({ unit_type: "count", basis_quantity: 1, serving_description: "1 serving" });
  });
});

describe("suggested target", () => {
  const base = { weightKg: 71.5, heightCm: 175, ageYears: 41, sex: "male" as const, activity: "light" as const };

  it("Mifflin-St Jeor with a deficit toward a lower goal weight", () => {
    const s = suggestTarget({ ...base, goalWeightKg: 68 });
    expect(s.bmr).toBe(1609);
    expect(s.maintenance).toBe(2212);
    expect(s.calories).toBe(1710);
    expect(s.adjustment).toBe(-500);
    expect(s.protein_g).toBe(109);
    expect(s.fat_g).toBe(48);
    expect(s.carbs_g).toBe(211);
  });

  it("maintenance when at goal; female formula; never below the floor", () => {
    expect(suggestTarget(base).adjustment).toBe(0);
    const f = suggestTarget({ weightKg: 50, heightCm: 155, ageYears: 60, sex: "female", activity: "sedentary", goalWeightKg: 45 });
    expect(f.bmr).toBe(1008);
    expect(f.calories).toBe(1200);
  });

  it("age from birth date", () => {
    expect(ageFrom("1985-12-01", new Date(2026, 10, 30))).toBe(40);
    expect(ageFrom("1985-11-30", new Date(2026, 10, 30))).toBe(41);
  });
});
