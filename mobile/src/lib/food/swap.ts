/**
 * The planned meal being swapped (ASC-89). Set when the add-food flow opens
 * from a planned meal's "Swap" button and cleared when that flow closes.
 * Whatever gets logged to the same day and slot meanwhile (a search pick, a
 * photo, a quick add, a saved meal) records the planned meal_id. In memory
 * only, like the add-flow draft.
 */
import type { SwapTarget } from "./nutrition";

let current: SwapTarget | null = null;

export function setSwap(s: SwapTarget | null): void {
  current = s;
}

export function getSwap(): SwapTarget | null {
  return current;
}
