import type { DistanceUnit, WeightUnit } from "./types";

/** The API is metric; the app converts for display/entry per profile. */
export const KG_PER_LB = 0.45359237;
export const KM_PER_MI = 1.609344;

const round = (n: number, dp: number) => Math.round(n * 10 ** dp) / 10 ** dp;

export function kgToDisplay(kg: number, unit: WeightUnit): number {
  return unit === "lb" ? round(kg / KG_PER_LB, 1) : round(kg, 1);
}

export function displayToKg(value: number, unit: WeightUnit): number {
  return unit === "lb" ? round(value * KG_PER_LB, 2) : round(value, 2);
}

export function kmToDisplay(km: number, unit: DistanceUnit): number {
  return unit === "mi" ? round(km / KM_PER_MI, 2) : round(km, 2);
}

export function displayToKm(value: number, unit: DistanceUnit): number {
  return unit === "mi" ? round(value * KM_PER_MI, 3) : round(value, 3);
}

export function formatWeight(kg: number | null | undefined, unit: WeightUnit): string | null {
  if (kg == null) return null;
  return `${kgToDisplay(kg, unit)} ${unit}`;
}
