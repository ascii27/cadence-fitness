/** Nutrition math for the food log: scaling, entry building, label → custom food, suggested target. */
import { newId } from "./ids";
import type {
  CustomFoodInput,
  EntrySource,
  FoodEntry,
  FoodEntryInput,
  FoodItem,
  LabelEstimate,
  Meal,
  NutrientKey,
  Nutrients,
  NutritionGoal,
  PlannedMeal,
  SavedMeal,
  Totals,
} from "./types";
import { NUTRIENT_KEYS } from "./types";

const r1 = (n: number) => Math.round(n * 10) / 10;

/** Nutrients for `amount` of a food whose values are per `basis`. */
export function scaleNutrients(n: Nutrients, basis: number, amount: number): Nutrients {
  const f = basis > 0 ? amount / basis : 0;
  const out: Nutrients = {};
  for (const k of NUTRIENT_KEYS) {
    const v = n[k];
    out[k] = v == null ? null : r1(v * f);
  }
  return out;
}

export function sumNutrients(rows: Nutrients[]): Totals {
  const t = Object.fromEntries(NUTRIENT_KEYS.map((k) => [k, 0])) as Totals;
  for (const r of rows) for (const k of NUTRIENT_KEYS) t[k] += r[k] ?? 0;
  for (const k of NUTRIENT_KEYS) t[k] = r1(t[k]);
  return t;
}

/** The amount a food starts at when picked: one serving, else its basis (100 g / 1 item). */
export function defaultAmount(item: FoodItem): number {
  return item.serving_quantity ?? item.basis_quantity;
}

export function describeServing(item: FoodItem, amount: number): string | null {
  if (item.serving_quantity && item.serving_description) {
    const servings = amount / item.serving_quantity;
    if (Math.abs(servings - 1) < 1e-6) return item.serving_description;
    return `${Math.round(servings * 100) / 100} × ${item.serving_description}`;
  }
  return item.serving_description ?? null;
}

function entrySourceFor(item: FoodItem): EntrySource {
  if (item.kind === "catalog") return "database";
  if (item.kind === "custom") return item.source === "label_scan" ? "label_scan" : "manual";
  return (item.source as EntrySource) === "quick_add" ? "quick_add" : "manual";
}

export function entryFromItem(item: FoodItem, amount: number, meal: Meal, date: string): FoodEntryInput {
  const n = scaleNutrients(item, item.basis_quantity, amount);
  return {
    ...n,
    id: newId(),
    local_date: date,
    meal,
    name: item.brand && item.kind !== "recent" ? `${item.name} (${item.brand})` : item.name,
    unit_type: item.unit_type,
    quantity: amount,
    serving_description: describeServing(item, amount),
    calories: n.calories ?? 0,
    source: entrySourceFor(item),
    food_ref: item.ref.startsWith("entry:") ? null : item.ref,
  };
}

export interface QuickAddInput {
  calories: number;
  name?: string;
  protein_g?: number | null;
  carbs_g?: number | null;
  fat_g?: number | null;
}

export function quickAddEntry(input: QuickAddInput, meal: Meal, date: string): FoodEntryInput {
  if (!(input.calories >= 0)) throw new Error("Calories are required");
  return {
    id: newId(),
    local_date: date,
    meal,
    name: input.name?.trim() || "Quick add",
    unit_type: "count",
    quantity: 1,
    calories: Math.round(input.calories),
    protein_g: input.protein_g ?? null,
    carbs_g: input.carbs_g ?? null,
    fat_g: input.fat_g ?? null,
    source: "quick_add",
  };
}

/** A confirmed label scan as a custom food, keeping the label's basis. */
export function labelToCustomFood(label: LabelEstimate): CustomFoodInput {
  const n: Nutrients = {};
  for (const k of NUTRIENT_KEYS) n[k as NutrientKey] = label[k] ?? null;
  const base = { ...n, calories: label.calories, name: label.name?.trim() || "Scanned food", brand: label.brand, source: "label_scan" as const };
  if (label.basis === "per_100g") return { ...base, unit_type: "mass", basis_quantity: 100, serving_description: label.serving_description };
  if (label.basis === "per_100ml") return { ...base, unit_type: "volume", basis_quantity: 100, serving_description: label.serving_description };
  // Per serving / per package: in g or ml when the label says how much, else one item.
  if (label.basis_amount && label.basis_unit) {
    return {
      ...base,
      unit_type: label.basis_unit === "ml" ? "volume" : "mass",
      basis_quantity: label.basis_amount,
      serving_quantity: label.basis_amount,
      serving_description: label.serving_description ?? (label.basis === "per_package" ? "1 package" : "1 serving"),
    };
  }
  return {
    ...base,
    unit_type: "count",
    basis_quantity: 1,
    serving_description: label.serving_description ?? (label.basis === "per_package" ? "1 package" : "1 serving"),
  };
}

// ---- Suggested calorie target (Mifflin-St Jeor) ----
export type ActivityLevel = "sedentary" | "light" | "moderate" | "active";
export const ACTIVITY_FACTOR: Record<ActivityLevel, number> = { sedentary: 1.2, light: 1.375, moderate: 1.55, active: 1.725 };
export const ACTIVITY_LABEL: Record<ActivityLevel, string> = {
  sedentary: "Desk-bound", light: "Light (1–3 workouts/wk)", moderate: "Moderate (3–5/wk)", active: "Very active",
};

export interface BodyProfile {
  weightKg: number;
  heightCm: number;
  ageYears: number;
  sex: "female" | "male";
  activity: ActivityLevel;
  goalWeightKg?: number | null;
}

export interface Suggestion {
  bmr: number;
  maintenance: number;
  /** Negative for a deficit (losing), positive for a surplus (gaining). */
  adjustment: number;
  calories: number;
  protein_g: number;
  fat_g: number;
  carbs_g: number;
  /** The same macros as a PFC split of their energy, for the goal. */
  split: MacroSplit;
}

/** Whole years between a YYYY-MM-DD birth date and `today`. */
export function ageFrom(birthDate: string, today: Date = new Date()): number {
  const [y, m, d] = birthDate.split("-").map(Number);
  let age = today.getFullYear() - y;
  if (today.getMonth() + 1 < m || (today.getMonth() + 1 === m && today.getDate() < d)) age -= 1;
  return age;
}

const round10 = (n: number) => Math.round(n / 10) * 10;

/**
 * Mifflin-St Jeor BMR × activity factor, then a 500 kcal/day deficit (about
 * 0.5 kg a week) when the goal weight is lower, or +250 when higher. Never
 * below BMR or a 1200 (female) / 1500 (male) kcal floor. Macros: protein
 * 1.6 g per kg of goal weight, fat 25% of calories, carbs the rest.
 */
export function suggestTarget(p: BodyProfile): Suggestion {
  const bmr = 10 * p.weightKg + 6.25 * p.heightCm - 5 * p.ageYears + (p.sex === "male" ? 5 : -161);
  const maintenance = bmr * ACTIVITY_FACTOR[p.activity];
  const goal = p.goalWeightKg ?? p.weightKg;
  let adjustment = 0;
  if (goal < p.weightKg - 0.5) adjustment = -500;
  else if (goal > p.weightKg + 0.5) adjustment = 250;
  const floor = Math.max(bmr, p.sex === "male" ? 1500 : 1200);
  const calories = round10(Math.max(maintenance + adjustment, floor));
  const protein_g = Math.round(1.6 * goal);
  const fat_g = Math.round((calories * 0.25) / 9);
  const carbs_g = Math.max(0, Math.round((calories - protein_g * 4 - fat_g * 9) / 4));
  return {
    bmr: Math.round(bmr),
    maintenance: Math.round(maintenance),
    adjustment: calories - round10(maintenance),
    calories,
    protein_g,
    fat_g,
    carbs_g,
    split: splitFromGrams(protein_g, fat_g, carbs_g) ?? { protein_pct: 30, fat_pct: 25, carbs_pct: 45 },
  };
}

// ---- Goal split (ASC-89): calories + protein/fat/carbs as whole percents adding up to 100 ----
export const KCAL_PER_G = { protein: 4, fat: 9, carbs: 4 } as const;

export interface MacroSplit {
  protein_pct: number;
  fat_pct: number;
  carbs_pct: number;
}

/** Grams as a whole-percent split of their energy, rounded so the three add up to 100
 * (largest remainder; same as the server's gram-goal migration). */
export function splitFromGrams(protein_g: number, fat_g: number, carbs_g: number): MacroSplit | null {
  const kcal = [protein_g * KCAL_PER_G.protein, fat_g * KCAL_PER_G.fat, carbs_g * KCAL_PER_G.carbs];
  const total = kcal[0] + kcal[1] + kcal[2];
  if (!(total > 0)) return null;
  const exact = kcal.map((k) => (k * 100) / total);
  const pct = exact.map(Math.floor);
  const order = [0, 1, 2].sort((a, b) => exact[b] - pct[b] - (exact[a] - pct[a]));
  for (const i of order.slice(0, 100 - (pct[0] + pct[1] + pct[2]))) pct[i] += 1;
  return { protein_pct: pct[0], fat_pct: pct[1], carbs_pct: pct[2] };
}

/** Why a split can't be saved, or null if it can. All empty = no macro goal. */
export function splitError(p: number | null, f: number | null, c: number | null): string | null {
  const vals = [p, f, c];
  if (vals.every((v) => v == null)) return null;
  if (vals.some((v) => v == null)) return "Set protein, fat and carbs together.";
  if (vals.some((v) => !Number.isInteger(v) || v! < 0 || v! > 100)) return "Use whole percents from 0 to 100.";
  const sum = p! + f! + c!;
  return sum === 100 ? null : `Adds up to ${sum}%. Make it 100%.`;
}

/** Daily grams implied by a goal (calories × percent ÷ kcal per gram), for showing grams against it. */
export function goalGrams(goal: Pick<NutritionGoal, "calories" | "protein_pct" | "fat_pct" | "carbs_pct"> | null | undefined) {
  if (!goal || goal.calories == null || goal.protein_pct == null || goal.fat_pct == null || goal.carbs_pct == null) return null;
  const g = (pct: number, per: number) => Math.round((goal.calories! * pct) / 100 / per);
  return {
    protein_g: g(goal.protein_pct, KCAL_PER_G.protein),
    fat_g: g(goal.fat_pct, KCAL_PER_G.fat),
    carbs_g: g(goal.carbs_pct, KCAL_PER_G.carbs),
  };
}

// ---- Planned meals from the Eva wallboard (ASC-89) ----
export function describeServings(servings: number): string {
  const n = Math.round(servings * 100) / 100;
  return n === 1 ? "1 serving" : `${n} servings`;
}

/** Log a planned meal as is: the plan's nutrition is already for the planned portion. */
export function entryFromPlanned(p: PlannedMeal, meal: Meal, date: string): FoodEntryInput {
  if (!p.nutrition) throw new Error("This meal's nutrition is still being estimated");
  return {
    id: newId(),
    local_date: date,
    meal,
    name: p.name,
    unit_type: "count",
    quantity: p.servings,
    serving_description: describeServings(p.servings),
    calories: Math.round(p.nutrition.calories),
    protein_g: p.nutrition.protein_g ?? null,
    fat_g: p.nutrition.fat_g ?? null,
    carbs_g: p.nutrition.carbs_g ?? null,
    source: "meal_plan",
    planned_meal_id: p.meal_id,
  };
}

export interface SwapTarget {
  date: string;
  meal: Meal;
  plannedMealId: string;
}

/** Mark entries as a swap for a planned meal: only the ones logged to that day and slot. */
export function tagSwap(entries: FoodEntryInput[], swap: SwapTarget | null): FoodEntryInput[] {
  if (!swap) return entries;
  return entries.map((e) =>
    e.local_date === swap.date && e.meal === swap.meal && !e.planned_meal_id ? { ...e, planned_meal_id: swap.plannedMealId } : e,
  );
}

/** What happened to a planned meal on the day: not yet logged, logged as planned, or swapped. */
export function plannedStatus(
  mealId: string,
  entries: Pick<FoodEntry, "planned_meal_id" | "source" | "name" | "deleted_at">[],
): { kind: "open" } | { kind: "logged" } | { kind: "swapped"; names: string[] } {
  const mine = entries.filter((e) => e.planned_meal_id === mealId && !e.deleted_at);
  if (!mine.length) return { kind: "open" };
  if (mine.some((e) => e.source === "meal_plan")) return { kind: "logged" };
  return { kind: "swapped", names: mine.map((e) => e.name) };
}

// ---- Custom food form ----
export type CustomBasis = "serving" | "100g" | "100ml";

export interface CustomFoodForm extends Nutrients {
  name: string;
  brand?: string | null;
  basis: CustomBasis;
  /** For "serving": what one serving is, e.g. "1 bar". */
  servingDescription?: string | null;
  /** For "serving": its weight in grams, if known (lets the user log by weight). */
  servingGrams?: number | null;
  calories: number;
  source?: "manual" | "label_scan";
}

export function customFoodFromForm(f: CustomFoodForm): CustomFoodInput {
  const n: Nutrients = {};
  for (const k of NUTRIENT_KEYS) n[k] = f[k] ?? null;
  const base = { ...n, calories: f.calories, name: f.name.trim(), brand: f.brand?.trim() || null, source: f.source ?? "manual" };
  if (f.basis === "100g") return { ...base, unit_type: "mass", basis_quantity: 100, serving_description: f.servingDescription || null };
  if (f.basis === "100ml") return { ...base, unit_type: "volume", basis_quantity: 100, serving_description: f.servingDescription || null };
  const desc = f.servingDescription?.trim() || "1 serving";
  if (f.servingGrams && f.servingGrams > 0) {
    return { ...base, unit_type: "mass", basis_quantity: f.servingGrams, serving_quantity: f.servingGrams, serving_description: desc };
  }
  return { ...base, unit_type: "count", basis_quantity: 1, serving_description: desc };
}

/** Breakfast before 10:30, lunch before 15:00, dinner before 21:00, else a snack. */
export function mealForTime(d: Date = new Date()): Meal {
  const m = d.getHours() * 60 + d.getMinutes();
  if (m < 10 * 60 + 30) return "breakfast";
  if (m < 15 * 60) return "lunch";
  if (m < 21 * 60) return "dinner";
  return "snack";
}

/** Copy a saved meal into a meal slot on a day: independent entries with client ids. */
export function entriesFromSavedMeal(meal: SavedMeal, slot: Meal, date: string): FoodEntryInput[] {
  return meal.items.map((i) => ({
    name: i.name,
    unit_type: i.unit_type,
    quantity: i.quantity,
    serving_description: i.serving_description,
    calories: i.calories,
    protein_g: i.protein_g ?? null,
    carbs_g: i.carbs_g ?? null,
    fat_g: i.fat_g ?? null,
    sugar_g: i.sugar_g ?? null,
    fiber_g: i.fiber_g ?? null,
    sodium_mg: i.sodium_mg ?? null,
    food_ref: i.food_ref ?? null,
    id: newId(),
    local_date: date,
    meal: slot,
    source: "manual",
    external_id: `meal:${meal.id}`,
  }));
}
