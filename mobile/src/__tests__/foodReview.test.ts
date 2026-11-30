import { entriesFromLines, finishPhotoMeal, lineFromItem, lineNutrients, linesFromEstimate, linesFromSavedMeal, matchesQuery, removeLine, reviewTotals, savedItemsFromLines, setQuantity } from "@/lib/food/review";
import type { MealEstimate, SavedMeal } from "@/lib/food/types";
import { downscaleSize } from "@/lib/food/photo";

jest.mock("expo-image-manipulator", () => ({ ImageManipulator: {}, SaveFormat: { JPEG: "jpeg" } }));
jest.mock("expo-image-picker", () => ({}));
jest.mock("expo-file-system", () => ({ File: class {} }));

const estimate: MealEstimate = {
  mode: "meal",
  items: [
    { name: "Rice", unit_type: "mass", quantity: 180, serving_description: "1 bowl", calories: 300, protein_g: 5, carbs_g: 66, fat_g: 1, confidence: 0.8 },
    { name: "Gyoza", unit_type: "count", quantity: 6, serving_description: null, calories: 280, protein_g: 12, carbs_g: 30, fat_g: 12, confidence: 0.4 },
    { name: "Nothing", unit_type: "mass", quantity: 0, serving_description: null, calories: 0, protein_g: null, carbs_g: null, fat_g: null, confidence: 0.1 },
  ],
  reference_suggestion: null, notes: null, estimates_used_today: 1, daily_limit: 30,
};

describe("estimate review", () => {
  it("turns items into editable lines (zero portions dropped)", () => {
    const lines = linesFromEstimate(estimate);
    expect(lines.map((l) => l.name)).toEqual(["Rice", "Gyoza"]);
    expect(reviewTotals(lines).calories).toBe(580);
  });

  it("changing a portion rescales its nutrients", () => {
    let lines = linesFromEstimate(estimate);
    lines = setQuantity(lines, lines[0].key, 90);
    expect(lineNutrients(lines[0])).toMatchObject({ calories: 150, carbs_g: 33 });
    lines = setQuantity(lines, lines[1].key, 4);
    expect(lineNutrients(lines[1]).calories).toBeCloseTo(186.7, 1);
  });

  it("removing and adding items", () => {
    let lines = linesFromEstimate(estimate);
    lines = removeLine(lines, lines[1].key);
    lines = [...lines, lineFromItem({ kind: "catalog", ref: "catalog:7", name: "Miso soup", unit_type: "volume", basis_quantity: 100, serving_quantity: 200, calories: 30 })];
    expect(lines.map((l) => l.name)).toEqual(["Rice", "Miso soup"]);
    expect(reviewTotals(lines).calories).toBe(360);
  });

  it("logged entries stay flagged as estimates with their confidence", () => {
    const lines = linesFromEstimate(estimate);
    const added = lineFromItem({ kind: "catalog", ref: "catalog:7", name: "Miso soup", unit_type: "volume", basis_quantity: 100, serving_quantity: 200, calories: 30 });
    const entries = entriesFromLines([...lines, added], "dinner", "2026-11-30");
    expect(entries.map((e) => [e.source, e.confidence])).toEqual([["photo_estimate", 0.8], ["photo_estimate", 0.4], ["database", null]]);
    expect(entries[2]).toMatchObject({ quantity: 200, calories: 60, food_ref: "catalog:7" });
    expect(new Set(entries.map((e) => e.id)).size).toBe(3);
  });
});

describe("save-meal prompt", () => {
  const entries = entriesFromLines(linesFromEstimate(estimate), "dinner", "2026-11-30");
  const deps = () => ({
    createMeal: jest.fn(async (b: { id: string; name: string; items: unknown[] }) => ({ id: b.id })),
    uploadPhoto: jest.fn(async () => undefined),
    deleteLocal: jest.fn(),
  });

  it("no: nothing is saved or uploaded, the local photo is deleted", async () => {
    const d = deps();
    expect(await finishPhotoMeal({ save: false }, entries, "file:///p.jpg", d)).toEqual({ mealId: null });
    expect(d.createMeal).not.toHaveBeenCalled();
    expect(d.uploadPhoto).not.toHaveBeenCalled();
    expect(d.deleteLocal).toHaveBeenCalledWith("file:///p.jpg");
  });

  it("yes: saves the meal, uploads the photo, then deletes the local copy", async () => {
    const d = deps();
    const res = await finishPhotoMeal({ save: true, name: "Gyoza set", mealId: "meal_abc12345" }, entries, "file:///p.jpg", d);
    expect(res.mealId).toBe("meal_abc12345");
    expect(d.createMeal).toHaveBeenCalledWith(expect.objectContaining({ id: "meal_abc12345", name: "Gyoza set" }));
    expect(d.createMeal.mock.calls[0][0].items).toHaveLength(2);
    expect(d.uploadPhoto).toHaveBeenCalledWith("meal_abc12345", "file:///p.jpg");
    expect(d.deleteLocal).toHaveBeenCalledWith("file:///p.jpg");
  });

  it("a failed upload keeps the photo for a retry with the same meal id", async () => {
    const d = deps();
    d.uploadPhoto.mockRejectedValueOnce(new Error("offline"));
    await expect(finishPhotoMeal({ save: true, name: "x", mealId: "meal_abc12345" }, entries, "file:///p.jpg", d)).rejects.toThrow();
    expect(d.deleteLocal).not.toHaveBeenCalled();
    await finishPhotoMeal({ save: true, name: "x", mealId: "meal_abc12345" }, entries, "file:///p.jpg", d);
    expect(d.createMeal.mock.calls.map((c) => c[0].id)).toEqual(["meal_abc12345", "meal_abc12345"]);
    expect(d.deleteLocal).toHaveBeenCalledTimes(1);
  });
});

describe("photo downscale", () => {
  it("limits the longest side and never upscales", () => {
    expect(downscaleSize(4032, 3024)).toEqual({ width: 1568 });
    expect(downscaleSize(3024, 4032)).toEqual({ height: 1568 });
    expect(downscaleSize(1200, 900)).toBeNull();
  });
});

describe("saved meal editing (ASC-85)", () => {
  const meal: SavedMeal = {
    id: "m1", name: "Teishoku", has_photo: true, created_at: "", updated_at: "", totals: {} as never,
    items: [
      { name: "Rice", unit_type: "mass", quantity: 150, serving_description: "1 bowl", calories: 250, carbs_g: 55, food_ref: "catalog:7" },
      { name: "Quick add", unit_type: "count", quantity: null, serving_description: null, calories: 120 },
    ],
  };

  it("round-trips unchanged items", () => {
    const items = savedItemsFromLines(linesFromSavedMeal(meal));
    expect(items).toEqual([
      expect.objectContaining({ name: "Rice", unit_type: "mass", quantity: 150, serving_description: "1 bowl", calories: 250, carbs_g: 55, food_ref: "catalog:7" }),
      expect.objectContaining({ name: "Quick add", unit_type: "count", quantity: 1, calories: 120 }),
    ]);
  });

  it("changing a portion rescales the item and drops its serving label", () => {
    let lines = linesFromSavedMeal(meal);
    lines = setQuantity(lines, lines[0].key, 300);
    const [rice] = savedItemsFromLines(lines);
    expect(rice).toMatchObject({ quantity: 300, calories: 500, carbs_g: 110, serving_description: null });
  });

  it("removed and zero-amount lines are not saved; added foods are", () => {
    let lines = linesFromSavedMeal(meal);
    lines = removeLine(lines, lines[1].key);
    lines = setQuantity(lines, lines[0].key, 0);
    lines = [...lines, lineFromItem({ kind: "custom", ref: "custom:9", name: "Natto", unit_type: "count", basis_quantity: 1, calories: 90 })];
    expect(savedItemsFromLines(lines).map((i) => [i.name, i.calories, i.food_ref])).toEqual([["Natto", 90, "custom:9"]]);
  });

  it("matches every word against any field, ignoring case", () => {
    expect(matchesQuery("", "anything")).toBe(true);
    expect(matchesQuery("curry NIGHT", "Curry night", "Katsu")).toBe(true);
    expect(matchesQuery("natto", "Usual breakfast", "Natto", null)).toBe(true);
    expect(matchesQuery("natto pizza", "Usual breakfast", "Natto")).toBe(false);
  });
});
