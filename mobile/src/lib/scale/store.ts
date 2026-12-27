/**
 * What Cadence remembers about the scale, and what happens to each weigh-in:
 * saved to Apple Health (then synced), held for a yes/no, or ignored.
 * Persisted, so a question or a failed save survives closing the app.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";

import { saveBodyMeasurements } from "../healthkit/native";
import { syncHealthNow, type HealthSyncResult } from "../healthkit/sync";
import { classify, decideOwner, leanMassKg, type HandledReading, type Outcome, type ScaleOwner, type ScaleReading } from "./protocol";

const K_SCALE = "cadence.scale";
const KEEP_SEEN = 20;
const KEEP_PENDING = 5;

export interface ScaleDevice {
  id: string;
  name: string;
}

/** What to write to Health; null fields are left out. */
export interface Unsaved {
  key: string;
  at: number;
  weightKg: number | null;
  bodyFatPct: number | null;
  leanMassKg: number | null;
}

export interface ScaleState {
  device: ScaleDevice | null;
  owner: ScaleOwner | null;
  /** Weigh-ins waiting for "is this you?". */
  pending: HandledReading[];
  /** Weigh-ins Apple Health refused. */
  unsaved: Unsaved[];
  seen: HandledReading[];
  last: HandledReading | null;
  /** The scale's last payload as sent, for checking the protocol. */
  raw: string | null;
  error: string | null;
}

const EMPTY: ScaleState = { device: null, owner: null, pending: [], unsaved: [], seen: [], last: null, raw: null, error: null };

const listeners = new Set<(s: ScaleState) => void>();
export function onScaleChange(fn: (s: ScaleState) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

const syncListeners = new Set<(r: HealthSyncResult) => void>();
/** Lets the app refresh its caches once a weigh-in has reached Cadence. */
export function onScaleSynced(fn: (r: HealthSyncResult) => void): () => void {
  syncListeners.add(fn);
  return () => syncListeners.delete(fn);
}

export async function loadScale(): Promise<ScaleState> {
  const v = await AsyncStorage.getItem(K_SCALE);
  return v ? { ...EMPTY, ...(JSON.parse(v) as Partial<ScaleState>) } : EMPTY;
}

async function write(next: ScaleState): Promise<ScaleState> {
  await AsyncStorage.setItem(K_SCALE, JSON.stringify(next));
  for (const fn of listeners) fn(next);
  return next;
}

// One change at a time: the scale can deliver the same result twice at once.
let queue: Promise<unknown> = Promise.resolve();
function inOrder<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

export function pairScale(device: ScaleDevice): Promise<void> {
  return inOrder(async () => {
    await write({ ...(await loadScale()), device, error: null });
  });
}

/** Forget the scale (Settings) or the account (sign-out). */
export function clearScaleState(): Promise<void> {
  return inOrder(async () => {
    await AsyncStorage.removeItem(K_SCALE);
    for (const fn of listeners) fn(EMPTY);
  });
}

/** Keep the payload for Settings, with an error when it couldn't be used. */
export function noteRaw(raw: string | null, error: string | null): Promise<void> {
  return inOrder(async () => {
    const s = await loadScale();
    if (s.device) await write({ ...s, raw, error: error ?? s.error });
  });
}

const measurements = (r: HandledReading): Unsaved => ({
  key: r.key,
  at: r.at,
  weightKg: r.weightKg,
  bodyFatPct: r.bodyFatPct,
  leanMassKg: r.bodyFatPct == null ? null : leanMassKg(r.weightKg, r.bodyFatPct),
});

/** Write everything unsaved to Health. True if anything was saved. */
async function saveAll(state: ScaleState): Promise<boolean> {
  const failed: Unsaved[] = [];
  let error: string | null = null;
  for (const m of state.unsaved) {
    try {
      await saveBodyMeasurements({ ...m, at: new Date(m.at) });
    } catch (e) {
      failed.push(m);
      const why = e instanceof Error ? e.message : String(e);
      error = `Couldn't save to Apple Health. In the Health app, check that Cadence may write weight, body fat and lean mass. (${why})`;
    }
  }
  await write({ ...state, unsaved: failed, error });
  return failed.length < state.unsaved.length;
}

/** The weigh-in is safe in Health by now, so a failed sync is only shown and retried by the normal sync. */
async function syncAfter(saved: boolean): Promise<void> {
  if (!saved) return;
  try {
    const res = await syncHealthNow();
    for (const fn of syncListeners) fn(res);
  } catch {
    /* syncHealth records its own errors */
  }
}

function remember(s: ScaleState, r: HandledReading): ScaleState {
  return { ...s, last: r, seen: [r, ...s.seen.filter((x) => x.key !== r.key)].slice(0, KEEP_SEEN) };
}

export async function handleReading(reading: ScaleReading, now: number = Date.now()): Promise<void> {
  const saved = await inOrder(async () => {
    let s = await loadScale();
    if (!s.device) return false; // forgotten or signed out while the result was in flight
    const seen = classify(reading, s.seen, now);
    if (seen.kind === "duplicate") return false;

    if (seen.kind === "adds_fat") {
      const merged: HandledReading = { ...seen.previous, bodyFatPct: reading.bodyFatPct };
      s = remember(s, merged);
      s = { ...s, pending: s.pending.map((p) => (p.key === merged.key ? merged : p)) };
      if (merged.outcome !== "saved") {
        await write(s);
        return false;
      }
      const waiting = s.unsaved.some((u) => u.key === merged.key);
      const full = measurements(merged);
      const unsaved = waiting
        ? s.unsaved.map((u) => (u.key === merged.key ? full : u))
        : [...s.unsaved, { ...full, weightKg: null }];
      return saveAll({ ...s, unsaved });
    }

    const decision = decideOwner(reading, s.owner);
    const outcome: Outcome = decision === "save" ? "saved" : decision === "ask" ? "pending" : "ignored";
    const handled: HandledReading = { ...reading, key: reading.id ?? `${reading.at}-${reading.weightKg}`, outcome, seenAt: now };
    s = remember(s, handled);
    if (outcome === "saved") return saveAll({ ...s, unsaved: [...s.unsaved, measurements(handled)] });
    if (outcome === "pending") s = { ...s, pending: [handled, ...s.pending].slice(0, KEEP_PENDING) };
    await write(s);
    return false;
  });
  await syncAfter(saved);
}

/** Answer "is this you?". A yes on a tagged weigh-in also tells us which scale user is you. */
export async function answerPending(key: string, mine: boolean): Promise<void> {
  const saved = await inOrder(async () => {
    let s = await loadScale();
    const found = s.pending.find((p) => p.key === key);
    if (!found) return false;
    const answered: HandledReading = { ...found, outcome: mine ? "saved" : "ignored" };
    s = {
      ...s,
      pending: s.pending.filter((p) => p.key !== key),
      seen: s.seen.map((x) => (x.key === key ? answered : x)),
      last: s.last?.key === key ? answered : s.last,
    };
    if (!mine) {
      await write(s);
      return false;
    }
    if (!s.owner && found.userId) s = { ...s, owner: { userId: found.userId, userName: found.userName } };
    return saveAll({ ...s, unsaved: [...s.unsaved, measurements(answered)] });
  });
  await syncAfter(saved);
}

export async function retryUnsaved(): Promise<void> {
  await syncAfter(await inOrder(async () => saveAll(await loadScale())));
}
