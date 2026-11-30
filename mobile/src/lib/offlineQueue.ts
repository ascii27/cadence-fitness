/**
 * Persisted queue of writes made while offline (AsyncStorage). Items are
 * replayed in order on reconnect/foreground; a failure stops the drain so
 * ordering is preserved. Cleared on sign-out (one account per device).
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import type { FoodEntryInput, FoodEntryPatch } from "./food/types";
import type { HealthEntryInput, LogCreate, LogPatch } from "./types";

const KEY = "cadence.offline_queue.v1";

export type QueuedItem =
  | { client_id: string; created_at: number; seq: number; kind: "create"; payload: LogCreate }
  | { client_id: string; created_at: number; seq: number; kind: "patch"; log_id: string; payload: LogPatch }
  | { client_id: string; created_at: number; seq: number; kind: "vitals"; date: string; payload: HealthEntryInput }
  | { client_id: string; created_at: number; seq: number; kind: "food_create"; payload: FoodEntryInput }
  | { client_id: string; created_at: number; seq: number; kind: "food_patch"; entry_id: string; payload: FoodEntryPatch }
  | { client_id: string; created_at: number; seq: number; kind: "food_delete"; entry_id: string };

type NewItem =
  | { kind: "create"; payload: LogCreate }
  | { kind: "patch"; log_id: string; payload: LogPatch }
  | { kind: "vitals"; date: string; payload: HealthEntryInput }
  | { kind: "food_create"; payload: FoodEntryInput }
  | { kind: "food_patch"; entry_id: string; payload: FoodEntryPatch }
  | { kind: "food_delete"; entry_id: string };

let seq = 0;
// Serialize read-modify-write cycles so concurrent enqueues don't drop items.
let chain: Promise<unknown> = Promise.resolve();
function locked<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn);
  chain = next.catch(() => undefined);
  return next;
}

async function read(): Promise<QueuedItem[]> {
  const raw = await AsyncStorage.getItem(KEY);
  if (!raw) return [];
  try {
    const items = JSON.parse(raw) as QueuedItem[];
    return Array.isArray(items) ? items : [];
  } catch {
    return [];
  }
}

async function write(items: QueuedItem[]): Promise<void> {
  await AsyncStorage.setItem(KEY, JSON.stringify(items));
}

function uuid(): string {
  return `q_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function enqueue(item: NewItem): Promise<QueuedItem> {
  return locked(async () => {
    const full = { ...item, client_id: uuid(), created_at: Date.now(), seq: seq++ } as QueuedItem;
    const items = await read();
    items.push(full);
    await write(items);
    return full;
  });
}

export async function list(): Promise<QueuedItem[]> {
  const items = await read();
  return items.sort((a, b) => a.created_at - b.created_at || a.seq - b.seq);
}

export async function count(): Promise<number> {
  return (await read()).length;
}

function remove(client_id: string): Promise<void> {
  return locked(async () => {
    await write((await read()).filter((i) => i.client_id !== client_id));
  });
}

export async function clear(): Promise<void> {
  await locked(() => AsyncStorage.removeItem(KEY));
}

export interface FlushResult {
  sent: number;
  remaining: number;
}

let flushing: Promise<FlushResult> | null = null;

/**
 * Drain the queue. `sender` throws on failure; the failed item and everything
 * after it stay queued for the next attempt. Concurrent calls share one drain.
 */
export function flush(sender: (item: QueuedItem) => Promise<void>): Promise<FlushResult> {
  if (flushing) return flushing;
  flushing = (async () => {
    let sent = 0;
    try {
      for (const item of await list()) {
        try {
          await sender(item);
        } catch {
          break;
        }
        await remove(item.client_id);
        sent += 1;
      }
      return { sent, remaining: await count() };
    } finally {
      flushing = null;
    }
  })();
  return flushing;
}
