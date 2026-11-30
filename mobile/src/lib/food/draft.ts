/**
 * Hand-off between add-flow screens (a picked food, a photo estimate). Kept in
 * memory only: route params can't carry objects, and none of this should
 * outlive the flow.
 */
import type { FoodEntry, FoodItem, LabelEstimate, MealEstimate } from "./types";

interface Draft {
  item?: FoodItem;
  entry?: FoodEntry;
  meal?: MealEstimate;
  label?: LabelEstimate;
  photoUri?: string;
}

let draft: Draft = {};

export function setDraft(d: Draft): void {
  draft = d;
}

export function getDraft(): Draft {
  return draft;
}

export function clearDraft(): void {
  draft = {};
}
