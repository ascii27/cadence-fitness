"""Request/response schemas for the food log (ASC-62). All values metric."""
from __future__ import annotations

from datetime import datetime
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, model_validator

Meal = Literal["breakfast", "lunch", "dinner", "snack"]
MEALS: tuple[str, ...] = ("breakfast", "lunch", "dinner", "snack")
UnitType = Literal["mass", "volume", "count"]
EntrySource = Literal[
    "manual", "quick_add", "database", "photo_estimate", "label_scan", "eva_voice", "eva_photo", "healthkit",
    "meal_plan",
]
ISO_DATE = r"^\d{4}-\d{2}-\d{2}$"

_kcal = Field(default=None, ge=0, le=20000)
_grams = Field(default=None, ge=0, le=5000)
_mg = Field(default=None, ge=0, le=100000)


class Nutrients(BaseModel):
    calories: Optional[float] = _kcal
    protein_g: Optional[float] = _grams
    carbs_g: Optional[float] = _grams
    fat_g: Optional[float] = _grams
    sugar_g: Optional[float] = _grams
    fiber_g: Optional[float] = _grams
    sodium_mg: Optional[float] = _mg


class Totals(BaseModel):
    calories: float = 0
    protein_g: float = 0
    carbs_g: float = 0
    fat_g: float = 0
    sugar_g: float = 0
    fiber_g: float = 0
    sodium_mg: float = 0


# ---- Entries ----
class FoodEntryIn(Nutrients):
    # Client-generated id (the app's offline queue) makes a replayed create a no-op.
    id: Optional[str] = Field(default=None, min_length=8, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    local_date: Optional[str] = Field(default=None, pattern=ISO_DATE)
    logged_at: Optional[datetime] = None
    meal: Meal
    name: str = Field(min_length=1, max_length=200)
    unit_type: UnitType = "count"
    quantity: Optional[float] = Field(default=None, ge=0, le=100000)
    serving_description: Optional[str] = Field(default=None, max_length=200)
    calories: float = Field(ge=0, le=20000)
    source: EntrySource = "manual"
    confidence: Optional[float] = Field(default=None, ge=0, le=1)
    food_ref: Optional[str] = Field(default=None, max_length=80)
    external_id: Optional[str] = Field(default=None, max_length=200)
    notes: Optional[str] = Field(default=None, max_length=2000)
    # The board's meal_id when logged from the meal plan, as planned or as a swap.
    planned_meal_id: Optional[str] = Field(default=None, max_length=200)


class FoodEntryPatch(Nutrients):
    local_date: Optional[str] = Field(default=None, pattern=ISO_DATE)
    meal: Optional[Meal] = None
    name: Optional[str] = Field(default=None, min_length=1, max_length=200)
    unit_type: Optional[UnitType] = None
    quantity: Optional[float] = Field(default=None, ge=0, le=100000)
    serving_description: Optional[str] = Field(default=None, max_length=200)
    notes: Optional[str] = Field(default=None, max_length=2000)
    dismissed: Optional[bool] = None


class FoodEntryOut(Nutrients):
    model_config = ConfigDict(from_attributes=True)

    id: str
    local_date: str
    logged_at: datetime
    meal: str
    name: str
    unit_type: str
    quantity: Optional[float] = None
    serving_description: Optional[str] = None
    source: str
    confidence: Optional[float] = None
    food_ref: Optional[str] = None
    external_id: Optional[str] = None
    dismissed_at: Optional[datetime] = None
    edited_at: Optional[datetime] = None
    notes: Optional[str] = None
    planned_meal_id: Optional[str] = None
    created_at: datetime
    updated_at: datetime
    deleted_at: Optional[datetime] = None


# ---- Apple Health import (ASC-86) ----
class HealthFoodIn(Nutrients):
    """One food another app wrote to Apple Health, grouped on the device."""

    # The HealthKit UUID of the food correlation, or of the group's first sample.
    external_id: str = Field(min_length=1, max_length=200)
    logged_at: datetime
    name: str = Field(min_length=1, max_length=200)
    calories: float = Field(ge=0, le=20000)
    # The app that wrote it (e.g. "MyFitnessPal"); shown on the entry.
    source_name: Optional[str] = Field(default=None, max_length=100)


class FoodImportIn(BaseModel):
    entries: list[HealthFoodIn] = Field(default_factory=list, max_length=2000)
    # HealthKit UUIDs deleted since the last sync: their imported entries go too,
    # unless the user edited them.
    deleted: list[str] = Field(default_factory=list, max_length=5000)


class FoodImportOut(BaseModel):
    created: int
    removed: int
    # Dates whose entries changed, so the app can refresh them.
    dates: list[str]


class EntriesFeedOut(BaseModel):
    entries: list[FoodEntryOut]
    # Pass back as `updated_since` for the next pull.
    next: Optional[datetime] = None


# ---- Goals ----
_pct = Field(default=None, ge=0, le=100)


class NutritionGoalIn(BaseModel):
    """A calorie goal plus a PFC split in whole percents of calories (ASC-89).
    Send all three percents (adding up to 100) or none."""

    effective_from: Optional[str] = Field(default=None, pattern=ISO_DATE)  # default: today
    calories: Optional[int] = Field(default=None, ge=500, le=10000)
    protein_pct: Optional[int] = _pct
    fat_pct: Optional[int] = _pct
    carbs_pct: Optional[int] = _pct

    @model_validator(mode="after")
    def _split_adds_up(self):
        split = (self.protein_pct, self.fat_pct, self.carbs_pct)
        if all(v is None for v in split):
            return self
        if any(v is None for v in split):
            raise ValueError("Set protein, fat and carbs percents together")
        if sum(split) != 100:
            raise ValueError("Protein, fat and carbs percents must add up to 100")
        return self


class NutritionGoalOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    effective_from: str
    calories: Optional[int] = None
    protein_pct: Optional[int] = None
    fat_pct: Optional[int] = None
    carbs_pct: Optional[int] = None


class GoalsOut(BaseModel):
    current: Optional[NutritionGoalOut] = None
    history: list[NutritionGoalOut] = Field(default_factory=list)


# ---- Meal plan from the Eva board (ASC-89) ----
PlanSlot = Literal["breakfast", "lunch", "dinner"]
PLAN_SLOTS: tuple[str, ...] = ("breakfast", "lunch", "dinner")


class PlannedNutrition(BaseModel):
    """For the planned portion (per serving × servings), so it can be logged as is."""

    calories: float = Field(ge=0)
    protein_g: Optional[float] = Field(default=None, ge=0)
    fat_g: Optional[float] = Field(default=None, ge=0)
    carbs_g: Optional[float] = Field(default=None, ge=0)


class PlannedMeal(BaseModel):
    meal_id: str = Field(min_length=1, max_length=200)
    name: str = Field(min_length=1, max_length=200)
    servings: float = Field(default=1, gt=0)
    # null while hermes is still estimating the meal.
    nutrition: Optional[PlannedNutrition] = None
    image_url: Optional[str] = None


class PlanOut(BaseModel):
    date: str
    # ok: the board answered · off: no board token configured · unavailable: the board failed.
    status: Literal["ok", "off", "unavailable"]
    slots: dict[str, list[PlannedMeal]] = Field(default_factory=lambda: {s: [] for s in PLAN_SLOTS})
    # Snacks are an allowance, never planned.
    snack_allowance_kcal: Optional[float] = None


# ---- Day view ----
class DayOut(BaseModel):
    date: str
    entries: list[FoodEntryOut]
    meals: dict[str, Totals]
    totals: Totals
    goal: Optional[NutritionGoalOut] = None
    # Active energy from the day's logged workouts (always reported).
    workout_kcal: int = 0
    # Added to the calorie goal only when the user's setting is on.
    workout_adjustment_kcal: int = 0
    target_calories: Optional[int] = None
    remaining_calories: Optional[int] = None


# ---- Foods (catalog, custom, recent) ----
class FoodItemOut(Nutrients):
    """A loggable food. Nutrients are per `basis_quantity` of `unit_type`."""

    kind: Literal["catalog", "custom", "recent"]
    ref: str  # food_ref for entries: "catalog:<id>" | "custom:<id>" | the entry's own ref
    name: str
    brand: Optional[str] = None
    unit_type: str
    basis_quantity: float
    serving_quantity: Optional[float] = None
    serving_description: Optional[str] = None
    source: Optional[str] = None  # usda | off | mext | manual | label_scan | entry source
    times_logged: Optional[int] = None


class RecentOut(BaseModel):
    recent: list[FoodItemOut]
    frequent: list[FoodItemOut]


class CustomFoodIn(Nutrients):
    name: str = Field(min_length=1, max_length=200)
    brand: Optional[str] = Field(default=None, max_length=200)
    unit_type: UnitType = "count"
    basis_quantity: float = Field(default=1.0, gt=0, le=100000)
    serving_quantity: Optional[float] = Field(default=None, gt=0, le=100000)
    serving_description: Optional[str] = Field(default=None, max_length=200)
    calories: float = Field(ge=0, le=20000)
    source: Literal["manual", "label_scan"] = "manual"


class CustomFoodPatch(Nutrients):
    name: Optional[str] = Field(default=None, min_length=1, max_length=200)
    brand: Optional[str] = Field(default=None, max_length=200)
    unit_type: Optional[UnitType] = None
    basis_quantity: Optional[float] = Field(default=None, gt=0, le=100000)
    serving_quantity: Optional[float] = Field(default=None, gt=0, le=100000)
    serving_description: Optional[str] = Field(default=None, max_length=200)


class CustomFoodOut(Nutrients):
    model_config = ConfigDict(from_attributes=True)

    id: str
    name: str
    brand: Optional[str] = None
    unit_type: str
    basis_quantity: float
    serving_quantity: Optional[float] = None
    serving_description: Optional[str] = None
    source: str
    created_at: datetime
    updated_at: datetime


# ---- Saved meals ----
class SavedMealItemIn(Nutrients):
    name: str = Field(min_length=1, max_length=200)
    unit_type: UnitType = "count"
    quantity: Optional[float] = Field(default=None, ge=0, le=100000)
    serving_description: Optional[str] = Field(default=None, max_length=200)
    calories: float = Field(ge=0, le=20000)
    food_ref: Optional[str] = Field(default=None, max_length=80)


class SavedMealIn(BaseModel):
    id: Optional[str] = Field(default=None, min_length=8, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    name: str = Field(min_length=1, max_length=200)
    items: list[SavedMealItemIn] = Field(min_length=1, max_length=50)


class SavedMealPatch(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=200)
    items: Optional[list[SavedMealItemIn]] = Field(default=None, min_length=1, max_length=50)


class SavedMealItemOut(Nutrients):
    model_config = ConfigDict(from_attributes=True)

    id: str
    name: str
    unit_type: str
    quantity: Optional[float] = None
    serving_description: Optional[str] = None
    food_ref: Optional[str] = None


class SavedMealOut(BaseModel):
    id: str
    name: str
    has_photo: bool
    items: list[SavedMealItemOut]
    totals: Totals
    created_at: datetime
    updated_at: datetime


class MealLogIn(BaseModel):
    local_date: Optional[str] = Field(default=None, pattern=ISO_DATE)
    meal: Meal
    source: EntrySource = "manual"


# ---- Photo / label estimates ----
class MealEstimateItem(BaseModel):
    name: str
    unit_type: UnitType
    quantity: float = Field(ge=0)
    serving_description: Optional[str] = None
    calories: float = Field(ge=0)
    protein_g: Optional[float] = Field(default=None, ge=0)
    carbs_g: Optional[float] = Field(default=None, ge=0)
    fat_g: Optional[float] = Field(default=None, ge=0)
    confidence: float = Field(ge=0, le=1)


class MealEstimateOut(BaseModel):
    mode: Literal["meal"] = "meal"
    items: list[MealEstimateItem]
    # When portions are hard to judge: an object to include next time (chopstick, card…).
    reference_suggestion: Optional[str] = None
    notes: Optional[str] = None
    estimates_used_today: int = 0
    daily_limit: int = 0


class LabelEstimateOut(Nutrients):
    mode: Literal["label"] = "label"
    name: Optional[str] = None
    brand: Optional[str] = None
    basis: Literal["per_100g", "per_100ml", "per_serving", "per_package"]
    # g or ml the basis covers, when the label says (e.g. a 45 g package).
    basis_amount: Optional[float] = Field(default=None, gt=0)
    basis_unit: Optional[Literal["g", "ml"]] = None
    serving_description: Optional[str] = None
    calories: float = Field(ge=0)
    # Japanese labels give 食塩相当量 (salt equivalent); sodium_mg is derived from it.
    salt_g: Optional[float] = Field(default=None, ge=0)
    confidence: float = Field(ge=0, le=1)
    estimates_used_today: int = 0
    daily_limit: int = 0
