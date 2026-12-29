/** The app's one cuff connection, and saving what it measured. */
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";

import { saveBloodPressure } from "../healthkit/native";
import { syncHealthNow, type HealthSyncResult } from "../healthkit/sync";
import { cuffBle } from "./native";
import { createCuffSession } from "./session";

export const cuffSession = createCuffSession(cuffBle);

// A reading can outlast auto-lock, and leaving the app stops the cuff.
const AWAKE = "cuff";
let awake = false;
cuffSession.subscribe(({ phase }) => {
  if (awake === (phase !== "idle")) return;
  awake = !awake;
  void (awake ? activateKeepAwakeAsync(AWAKE) : deactivateKeepAwake(AWAKE)).catch(() => undefined);
});

const syncListeners = new Set<(r: HealthSyncResult) => void>();
/** Lets the app refresh its caches once a reading has reached Cadence. */
export function onCuffSynced(fn: (r: HealthSyncResult) => void): () => void {
  syncListeners.add(fn);
  return () => syncListeners.delete(fn);
}

async function syncAfterSave(): Promise<void> {
  try {
    const res = await syncHealthNow();
    for (const fn of syncListeners) fn(res);
  } catch {
    /* the reading is safe in Health; syncHealth records its own errors */
  }
}

/** Save the finished reading, or the average of a set, to Apple Health, then sync it. It's kept if Health refuses. */
export async function saveCuffReading(): Promise<{ pulseSaved: boolean } | null> {
  const { result } = cuffSession.status();
  if (!result) return null;
  const { key, systolic, diastolic, pulse, at } = result;
  const saved = await saveBloodPressure({ key, systolic, diastolic, pulse, at: new Date(at) });
  if (cuffSession.status().result?.key === key) cuffSession.clear();
  void syncAfterSave();
  return saved;
}

/** Sign-out: stop the cuff and drop anything unsaved. */
export async function forgetCuff(): Promise<void> {
  await cuffSession.stop();
  cuffSession.clear();
}
