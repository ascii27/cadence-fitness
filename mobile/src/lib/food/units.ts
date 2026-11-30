/**
 * Food amounts: the API stores grams / millilitres / item counts; the app shows
 * metric or imperial per the user's `units_food`. Counted foods (eggs, slices)
 * are never converted.
 */
import type { FoodUnits } from "../types";
import type { UnitType } from "./types";

export const G_PER_OZ = 28.349523125;
export const ML_PER_FLOZ = 29.5735295625;

const round = (n: number, dp: number) => Math.round(n * 10 ** dp) / 10 ** dp;

/** The unit label for entry and display, or null for counted foods. */
export function amountUnit(unitType: UnitType, units: FoodUnits): string | null {
  if (unitType === "mass") return units === "imperial" ? "oz" : "g";
  if (unitType === "volume") return units === "imperial" ? "fl oz" : "ml";
  return null;
}

/** Stored amount (g / ml / count) → the number shown. */
export function toDisplayAmount(quantity: number, unitType: UnitType, units: FoodUnits): number {
  if (unitType === "count") return round(quantity, 2);
  if (units === "imperial") return round(quantity / (unitType === "mass" ? G_PER_OZ : ML_PER_FLOZ), 1);
  return round(quantity, 0);
}

/** The number typed → stored amount (g / ml / count). */
export function fromDisplayAmount(value: number, unitType: UnitType, units: FoodUnits): number {
  if (unitType === "count" || units === "metric") return round(value, 2);
  return round(value * (unitType === "mass" ? G_PER_OZ : ML_PER_FLOZ), 1);
}

export function formatAmount(quantity: number | null | undefined, unitType: UnitType, units: FoodUnits): string | null {
  if (quantity == null) return null;
  const n = toDisplayAmount(quantity, unitType, units);
  const unit = amountUnit(unitType, units);
  return unit ? `${n} ${unit}` : `${n} ×`;
}

/** A basis like "per 100 g" in the user's units. */
export function formatBasis(basisQuantity: number, unitType: UnitType, units: FoodUnits): string {
  if (unitType === "count") return basisQuantity === 1 ? "per item" : `per ${basisQuantity}`;
  return `per ${formatAmount(basisQuantity, unitType, units)}`;
}
