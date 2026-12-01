/** Food log API types (ASC-62). Mirrors backend/app/schemas_food.py. All metric. */

export type Meal = "breakfast" | "lunch" | "dinner" | "snack";
export const MEALS: Meal[] = ["breakfast", "lunch", "dinner", "snack"];
export const MEAL_LABEL: Record<Meal, string> = { breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner", snack: "Snacks" };

/** mass → grams, volume → millilitres, count → items/servings. */
export type UnitType = "mass" | "volume" | "count";

export type EntrySource =
  | "manual" | "quick_add" | "database" | "photo_estimate" | "label_scan" | "eva_voice" | "eva_photo" | "healthkit"
  /** Logged as planned from the Eva wallboard's meal plan (ASC-89). */
  | "meal_plan";

export const NUTRIENT_KEYS = ["calories", "protein_g", "carbs_g", "fat_g", "sugar_g", "fiber_g", "sodium_mg"] as const;
export type NutrientKey = (typeof NUTRIENT_KEYS)[number];

export type Nutrients = { [K in NutrientKey]?: number | null };
export type Totals = { [K in NutrientKey]: number };

export interface FoodEntryInput extends Nutrients {
  /** Client-generated; makes an offline replay idempotent. */
  id: string;
  local_date: string;
  logged_at?: string;
  meal: Meal;
  name: string;
  unit_type: UnitType;
  quantity?: number | null;
  serving_description?: string | null;
  calories: number;
  source: EntrySource;
  confidence?: number | null;
  food_ref?: string | null;
  external_id?: string | null;
  notes?: string | null;
  /** The board's meal_id when logged from the meal plan, as planned or as a swap. */
  planned_meal_id?: string | null;
}

export interface FoodEntryPatch extends Nutrients {
  local_date?: string;
  meal?: Meal;
  name?: string;
  unit_type?: UnitType;
  quantity?: number | null;
  serving_description?: string | null;
  notes?: string | null;
  /** Stop or resume counting an entry (imported duplicates). Not an edit. */
  dismissed?: boolean;
}

export interface FoodEntry extends Nutrients {
  id: string;
  local_date: string;
  logged_at: string;
  meal: Meal;
  name: string;
  unit_type: UnitType;
  quantity: number | null;
  serving_description: string | null;
  calories: number;
  source: EntrySource;
  confidence: number | null;
  food_ref: string | null;
  external_id: string | null;
  notes: string | null;
  planned_meal_id?: string | null;
  /** Set while the entry isn't counted (e.g. an imported duplicate). */
  dismissed_at?: string | null;
  /** Set once the user changed it; Apple Health never overwrites it then. */
  edited_at?: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  /** App-only: saved offline, not yet on the server. */
  pending?: boolean;
}

/** A calorie goal plus a PFC split: whole percents of calories adding up to 100. Never grams. */
export interface NutritionGoal {
  effective_from: string;
  calories: number | null;
  protein_pct: number | null;
  fat_pct: number | null;
  carbs_pct: number | null;
}

// ---- Meal plan from the Eva wallboard (ASC-89) ----
export type PlanSlot = "breakfast" | "lunch" | "dinner";

export interface PlannedMeal {
  /** Stable on the board; recorded on entries logged from it. */
  meal_id: string;
  name: string;
  servings: number;
  /** For the planned portion. null while Eva is still estimating the meal. */
  nutrition: { calories: number; protein_g: number | null; fat_g: number | null; carbs_g: number | null } | null;
  image_url: string | null;
}

export interface FoodPlan {
  date: string;
  /** off: no board configured on the server · unavailable: the board didn't answer. */
  status: "ok" | "off" | "unavailable";
  slots: Record<PlanSlot, PlannedMeal[]>;
  snack_allowance_kcal: number | null;
}

export interface FoodDay {
  date: string;
  entries: FoodEntry[];
  meals: Record<Meal, Totals>;
  totals: Totals;
  goal: NutritionGoal | null;
  workout_kcal: number;
  workout_adjustment_kcal: number;
  target_calories: number | null;
  remaining_calories: number | null;
}

/** A loggable food. Nutrients are per `basis_quantity` of `unit_type`. */
export interface FoodItem extends Nutrients {
  kind: "catalog" | "custom" | "recent";
  ref: string;
  name: string;
  brand?: string | null;
  unit_type: UnitType;
  basis_quantity: number;
  serving_quantity?: number | null;
  serving_description?: string | null;
  source?: string | null;
  times_logged?: number | null;
}

export interface RecentFoods {
  recent: FoodItem[];
  frequent: FoodItem[];
}

export interface CustomFoodInput extends Nutrients {
  name: string;
  brand?: string | null;
  unit_type: UnitType;
  basis_quantity: number;
  serving_quantity?: number | null;
  serving_description?: string | null;
  calories: number;
  source: "manual" | "label_scan";
}

export interface CustomFood extends CustomFoodInput {
  id: string;
  created_at: string;
  updated_at: string;
}

export interface SavedMealItem extends Nutrients {
  id?: string;
  name: string;
  unit_type: UnitType;
  quantity: number | null;
  serving_description: string | null;
  calories: number;
  food_ref?: string | null;
}

export interface SavedMeal {
  id: string;
  name: string;
  has_photo: boolean;
  items: SavedMealItem[];
  totals: Totals;
  created_at: string;
  updated_at: string;
}

export interface MealEstimateItem {
  name: string;
  unit_type: UnitType;
  quantity: number;
  serving_description: string | null;
  calories: number;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
  confidence: number;
}

export interface MealEstimate {
  mode: "meal";
  items: MealEstimateItem[];
  reference_suggestion: string | null;
  notes: string | null;
  estimates_used_today: number;
  daily_limit: number;
}

export interface LabelEstimate extends Nutrients {
  mode: "label";
  name: string | null;
  brand: string | null;
  basis: "per_100g" | "per_100ml" | "per_serving" | "per_package";
  basis_amount: number | null;
  basis_unit: "g" | "ml" | null;
  serving_description: string | null;
  calories: number;
  salt_g: number | null;
  confidence: number;
  estimates_used_today: number;
  daily_limit: number;
}
