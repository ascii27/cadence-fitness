/**
 * QardioBase 2 (B200) weigh-ins: what the scale sends and how to judge it.
 * Pure functions only; Bluetooth lives in native.ts, persistence in store.ts.
 */

export const QARDIO_SERVICE = "C8219E89-93E0-4169-A3DC-EA7959E866AF";
export const STATE_CHAR = "A78AF805-8F3F-4E8F-A964-318B768BC38C";
export const RESULT_CHAR = "B24F98BE-9CD4-4F82-B935-01F18F104EDE";
export const BATTERY_SERVICE = "180F";
export const BATTERY_CHAR = "2A19";

/** Values of the state characteristic that matter to us. */
export const STATE_MEASURING = 3;
export const STATE_RESULT_READY = 6;

export interface ScaleReading {
  /** Unique per weigh-in on the B200. */
  id: string | null;
  weightKg: number;
  bodyFatPct: number | null;
  /** The scale's own user, or null for a guest. */
  userId: string | null;
  userName: string | null;
  /** Epoch ms. */
  at: number;
}

export interface ScaleOwner {
  userId: string;
  userName: string | null;
}

export type Outcome = "saved" | "pending" | "ignored";

export interface HandledReading extends ScaleReading {
  key: string;
  outcome: Outcome;
  /** When the phone first read it (epoch ms). */
  seenAt: number;
}

/** Only the scale: matching "qardio" would also find the blood pressure cuff. */
export function isQardioBase(name: string | null | undefined): boolean {
  return !!name && name.toLowerCase().includes("qardiobase");
}

/** The payload as text, without its NUL padding. Null when it isn't valid UTF-8. */
export function decodeText(bytes: readonly number[]): string | null {
  try {
    const hex = bytes.map((b) => `%${b.toString(16).padStart(2, "0")}`).join("");
    return decodeURIComponent(hex).replace(/\0+$/, "").trim();
  } catch {
    return null;
  }
}

/** Numbers arrive as strings. Out of range (or missing) is null. */
function numberIn(value: unknown, min: number, max: number): number | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  return n >= min && n <= max ? n : null;
}

function text(value: unknown): string | null {
  const s = value == null ? "" : String(value).trim();
  return s || null;
}

const MAX_CLOCK_AGE_MS = 60 * 60 * 1000;
const MAX_CLOCK_AHEAD_MS = 60 * 1000;

/** The id ends in Unix seconds. Trust them only if the scale's clock looks right. */
function measuredAt(id: string | null, now: number): number {
  const seconds = id && /\d{10}$/.exec(id)?.[0];
  if (!seconds) return now;
  const at = Number(seconds) * 1000;
  return at >= now - MAX_CLOCK_AGE_MS && at <= now + MAX_CLOCK_AHEAD_MS ? at : now;
}

/** Null when the payload isn't a usable weigh-in. Weight is always kg. */
export function parseResult(bytes: readonly number[], now: number): ScaleReading | null {
  let raw: unknown;
  try {
    raw = JSON.parse(decodeText(bytes) ?? "");
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;

  const weightKg = numberIn(r.weight, 20, 400); // the range the API accepts
  if (weightKg == null) return null;
  // Impedance outside this range means no skin contact (socks), so fat is made up.
  const goodContact = r.z == null || numberIn(r.z, 200, 1200) != null;
  const id = text(r.id);
  const userId = text(r.userid);
  const guest = !userId || /^0+$/.test(userId);
  return {
    id,
    weightKg,
    bodyFatPct: goodContact ? numberIn(r.fat, 3, 60) : null,
    userId: guest ? null : userId,
    userName: guest ? null : text(r.user),
    at: measuredAt(id, now),
  };
}

export function leanMassKg(weightKg: number, bodyFatPct: number): number {
  return Math.round(weightKg * (1 - bodyFatPct / 100) * 100) / 100;
}

const REPEAT_WINDOW_MS = 180 * 1000;

export type Classified =
  | { kind: "new" }
  | { kind: "duplicate"; previous: HandledReading }
  | { kind: "adds_fat"; previous: HandledReading };

/** The scale hands out the same result again after a reconnect. */
export function classify(reading: ScaleReading, seen: readonly HandledReading[], now: number): Classified {
  const previous = seen.find((s) =>
    reading.id
      ? s.id === reading.id
      : !s.id && s.weightKg === reading.weightKg && s.userId === reading.userId && now - s.seenAt <= REPEAT_WINDOW_MS,
  );
  if (!previous) return { kind: "new" };
  const addsFat = previous.bodyFatPct == null && reading.bodyFatPct != null;
  return { kind: addsFat ? "adds_fat" : "duplicate", previous };
}

/** Never guess: a guest, or the first user seen, needs a yes from the person holding the phone. */
export function decideOwner(reading: ScaleReading, owner: ScaleOwner | null): "save" | "ignore" | "ask" {
  if (!reading.userId || !owner) return "ask";
  return reading.userId === owner.userId ? "save" : "ignore";
}
