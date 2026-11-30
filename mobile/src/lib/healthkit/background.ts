/**
 * Background sync via HealthKit background delivery (ASC-86). HealthKit wakes
 * the app, even after it was terminated, when another app writes one of the
 * watched types. Cadence then syncs without being opened:
 *
 * - food energy changed → food both ways (syncFood: cheap, not debounced);
 * - anything else → the normal sync (debounced), which includes food.
 *
 * Steps change all day and iOS delivers them at most hourly, so they double as
 * a heartbeat that carries Eva/web food entries out to Health. A wake gets
 * about 25 seconds; anchors and cursors only advance on success, so a run cut
 * short is simply retried by the next one.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";

import { getToken, loadToken } from "../session";
import * as hk from "./native";
import { isConnected, nutritionEnabled, recordSyncErrors, syncFood, syncHealth } from "./sync";

const K_BG_TYPES = "cadence.hk.background_types";

export const FOOD_TRIGGER = "HKQuantityTypeIdentifierDietaryEnergyConsumed";
const BASE_TYPES = [
  "HKQuantityTypeIdentifierBodyMass",
  "HKQuantityTypeIdentifierBloodPressureSystolic",
  "HKCategoryTypeIdentifierSleepAnalysis",
  "HKWorkoutTypeIdentifier",
  "HKQuantityTypeIdentifierStepCount",
];

export function backgroundTypes(nutrition: boolean): string[] {
  return nutrition ? [...BASE_TYPES, FOOD_TRIGGER] : [...BASE_TYPES];
}

export interface BackgroundSyncEvent {
  type: string;
  foodUpdated: string[];
  updated: string[];
  activityUpdated: string[];
  metricsUpdated: string[];
}

type Listener = (e: BackgroundSyncEvent) => void;
const listeners = new Set<Listener>();

/** Lets a mounted app refresh its caches after a background-triggered sync. */
export function onBackgroundSync(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

let subs: { remove: () => void }[] = [];
let subscribedKey = "";

function subscribe(types: string[]): void {
  const key = types.join(",");
  if (key === subscribedKey) return;
  unsubscribe();
  subs = types.map((t) => hk.onHealthChange(t, () => void handleChange(t)));
  subscribedKey = key;
}

function unsubscribe(): void {
  for (const s of subs) s.remove();
  subs = [];
  subscribedKey = "";
}

/** One Health change: sync what it affects. Never throws, never prompts. */
export async function handleChange(type: string): Promise<void> {
  try {
    // A background launch hasn't rendered the signed-in app: load the token here.
    await loadToken();
    if (!getToken() || !(await isConnected())) return;
    const event: BackgroundSyncEvent = { type, foodUpdated: [], updated: [], activityUpdated: [], metricsUpdated: [] };
    if (type === FOOD_TRIGGER) {
      const res = await syncFood();
      await recordSyncErrors(res.errors);
      event.foodUpdated = res.foodUpdated;
    } else {
      const res = await syncHealth({ interactive: false });
      Object.assign(event, {
        foodUpdated: res.foodUpdated,
        updated: res.updated,
        activityUpdated: res.activityUpdated,
        metricsUpdated: res.metricsUpdated,
      });
    }
    for (const fn of listeners) fn(event);
  } catch {
    /* syncs record their own errors; the next wake or foreground retries */
  }
}

/**
 * Register (or update) the watched types and subscribe. Safe to call often:
 * HealthKit is only reconfigured when the type list changes. Call at startup,
 * after connecting, and after turning food sync on.
 */
export async function enableBackgroundSync(): Promise<void> {
  try {
    if (!(await isConnected())) return;
    const types = backgroundTypes(await nutritionEnabled());
    const key = types.join(",");
    if ((await AsyncStorage.getItem(K_BG_TYPES)) !== key) {
      unsubscribe(); // re-route through the new observers
      await hk.configureBackground(types);
      await AsyncStorage.setItem(K_BG_TYPES, key);
    }
    subscribe(types);
  } catch {
    /* background delivery is a bonus; foreground sync still works */
  }
}

/** On sign-out: stop waking the app and drop the subscriptions. */
export async function disableBackgroundSync(): Promise<void> {
  unsubscribe();
  try {
    await AsyncStorage.removeItem(K_BG_TYPES);
    if (hk.available()) await hk.clearBackground();
  } catch {
    /* nothing registered */
  }
}

/** Test helper. */
export function _resetBackground(): void {
  unsubscribe();
  listeners.clear();
}
