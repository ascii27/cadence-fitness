/**
 * Photo-estimate review: each detected item is an editable line. Lines keep the
 * model's original quantity + nutrients as their basis, so changing the portion
 * rescales the numbers. Nothing here is a fact: lines from the photo stay
 * flagged as estimates when logged.
 */
import { newId } from "./ids";
import { defaultAmount, scaleNutrients, sumNutrients } from "./nutrition";
import type { EntrySource, FoodEntryInput, FoodItem, Meal, MealEstimate, Nutrients, SavedMeal, SavedMealItem, UnitType } from "./types";

export interface ReviewLine {
  key: string;
  name: string;
  unit_type: UnitType;
  quantity: number;
  serving_description: string | null;
  /** Nutrients per `basis` (the model's own portion, or the food's basis). */
  per: Nutrients;
  basis: number;
  confidence: number | null;
  source: EntrySource;
  food_ref: string | null;
}

export function linesFromEstimate(est: MealEstimate): ReviewLine[] {
  return est.items
    .filter((i) => i.quantity > 0)
    .map((i) => ({
      key: newId("ln"),
      name: i.name,
      unit_type: i.unit_type,
      quantity: i.quantity,
      serving_description: i.serving_description,
      per: { calories: i.calories, protein_g: i.protein_g, carbs_g: i.carbs_g, fat_g: i.fat_g },
      basis: i.quantity,
      confidence: i.confidence,
      source: "photo_estimate",
      food_ref: null,
    }));
}

/** A food the user added by search (an item the photo missed). */
export function lineFromItem(item: FoodItem): ReviewLine {
  return {
    key: newId("ln"),
    name: item.brand && item.kind !== "recent" ? `${item.name} (${item.brand})` : item.name,
    unit_type: item.unit_type,
    quantity: defaultAmount(item),
    serving_description: item.serving_description ?? null,
    per: item,
    basis: item.basis_quantity,
    confidence: null,
    source: item.kind === "catalog" ? "database" : "manual",
    food_ref: item.ref.startsWith("entry:") ? null : item.ref,
  };
}

export function lineNutrients(line: ReviewLine): Nutrients {
  return scaleNutrients(line.per, line.basis, line.quantity);
}

export function setQuantity(lines: ReviewLine[], key: string, quantity: number): ReviewLine[] {
  return lines.map((l) => (l.key === key ? { ...l, quantity: Math.max(0, quantity) } : l));
}

export function removeLine(lines: ReviewLine[], key: string): ReviewLine[] {
  return lines.filter((l) => l.key !== key);
}

export function reviewTotals(lines: ReviewLine[]) {
  return sumNutrients(lines.map(lineNutrients));
}

/** One entry per line with a quantity; photo lines keep their confidence. */
export function entriesFromLines(lines: ReviewLine[], meal: Meal, date: string): FoodEntryInput[] {
  return lines
    .filter((l) => l.quantity > 0)
    .map((l) => {
      const n = lineNutrients(l);
      return {
        ...n,
        id: newId(),
        local_date: date,
        meal,
        name: l.name,
        unit_type: l.unit_type,
        quantity: l.quantity,
        serving_description: l.quantity === l.basis ? l.serving_description : null,
        calories: n.calories ?? 0,
        source: l.source,
        confidence: l.confidence,
        food_ref: l.food_ref,
      };
    });
}

export function savedMealItems(entries: FoodEntryInput[]): SavedMealItem[] {
  return entries.map((e) => ({
    name: e.name,
    unit_type: e.unit_type,
    quantity: e.quantity ?? null,
    serving_description: e.serving_description ?? null,
    calories: e.calories,
    protein_g: e.protein_g ?? null,
    carbs_g: e.carbs_g ?? null,
    fat_g: e.fat_g ?? null,
    sugar_g: e.sugar_g ?? null,
    fiber_g: e.fiber_g ?? null,
    sodium_mg: e.sodium_mg ?? null,
    food_ref: e.food_ref ?? null,
  }));
}

export interface FinishDeps {
  createMeal: (body: { id: string; name: string; items: SavedMealItem[] }) => Promise<{ id: string }>;
  uploadPhoto: (mealId: string, uri: string) => Promise<unknown>;
  deleteLocal: (uri: string) => void;
}

/**
 * Resolve the "save as a meal?" prompt after a photo meal is logged. On yes the
 * meal is saved (with a stable client id, so a retry never duplicates it) and
 * the photo uploaded. The local photo is deleted once the prompt is resolved:
 * right away on no, after a successful upload on yes. If saving fails the
 * photo is kept so the user can retry (the screen deletes it if they leave).
 */
export async function finishPhotoMeal(
  choice: { save: false } | { save: true; name: string; mealId: string },
  entries: FoodEntryInput[],
  photoUri: string | null,
  deps: FinishDeps,
): Promise<{ mealId: string | null }> {
  if (!choice.save) {
    if (photoUri) deps.deleteLocal(photoUri);
    return { mealId: null };
  }
  const meal = await deps.createMeal({ id: choice.mealId, name: choice.name.trim() || "Saved meal", items: savedMealItems(entries) });
  if (photoUri) await deps.uploadPhoto(meal.id, photoUri);
  if (photoUri) deps.deleteLocal(photoUri);
  return { mealId: meal.id };
}

// ---- Editing a saved meal (ASC-85) ----
/** A saved meal's items as editable lines: each item's own portion is its basis. */
export function linesFromSavedMeal(meal: SavedMeal): ReviewLine[] {
  return meal.items.map((i) => {
    const hasQty = i.quantity != null && i.quantity > 0;
    return {
      key: newId("ln"),
      name: i.name,
      // An item saved without an amount (e.g. a quick add) is edited as a count of 1.
      unit_type: hasQty ? i.unit_type : "count",
      quantity: hasQty ? i.quantity! : 1,
      serving_description: i.serving_description,
      per: {
        calories: i.calories, protein_g: i.protein_g ?? null, carbs_g: i.carbs_g ?? null, fat_g: i.fat_g ?? null,
        sugar_g: i.sugar_g ?? null, fiber_g: i.fiber_g ?? null, sodium_mg: i.sodium_mg ?? null,
      },
      basis: hasQty ? i.quantity! : 1,
      confidence: null,
      source: "manual",
      food_ref: i.food_ref ?? null,
    };
  });
}

/** Lines back to saved-meal items (lines with no amount are dropped). */
export function savedItemsFromLines(lines: ReviewLine[]): SavedMealItem[] {
  return savedMealItems(entriesFromLines(lines, "snack", "1970-01-01"));
}

/** Every word of `q` appears in one of the fields (case-insensitive). Blank matches everything. */
export function matchesQuery(q: string, ...fields: (string | null | undefined)[]): boolean {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = fields.filter(Boolean).join(" ").toLowerCase();
  return words.every((w) => hay.includes(w));
}
