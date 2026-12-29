/**
 * One blood pressure reading, or a set with a rest between each, from finding
 * the cuff to letting it go. The app drives the pump, so every way out of a
 * reading that isn't a result also tells the cuff to stop. Readings already
 * finished survive whatever ends the set. The radio is injected (see native.ts).
 */
import { averageReadings, isQardioArm, parsePacket, type CuffReading } from "./protocol";

export interface CuffEvents {
  onRadio: (state: string) => void;
  onDiscover: (p: { id: string; name?: string | null }) => void;
  onDisconnect: (id: string) => void;
  onPacket: (id: string, bytes: number[]) => void;
}

export interface CuffBle {
  /** Start the radio (asks for permission the first time) and return its state. */
  init: (events: CuffEvents) => Promise<string>;
  scan: () => Promise<void>;
  stopScan: () => Promise<void>;
  connect: (id: string) => Promise<void>;
  disconnect: (id: string) => Promise<void>;
  /** Discover services and subscribe to measurements. False if it isn't a cuff we know. */
  open: (id: string) => Promise<boolean>;
  readBattery: (id: string) => Promise<number | null>;
  startCuff: (id: string) => Promise<void>;
  stopCuff: (id: string) => Promise<void>;
}

export type CuffPhase = "idle" | "searching" | "connecting" | "measuring" | "resting" | "stopping";

export interface CuffStatus {
  phase: CuffPhase;
  /** Pressure in the cuff right now, mmHg. */
  pressure: number | null;
  battery: number | null;
  /** How many readings were asked for. */
  total: number;
  /** The good ones so far. */
  readings: CuffReading[];
  /** When the next reading starts (epoch ms), while resting. */
  restUntil: number | null;
  /** The average of `readings`, once finished, until it's saved or discarded. */
  result: CuffReading | null;
  error: string | null;
  /** The last packets as sent (hex), for checking the protocol. */
  raw: string | null;
}

const SEARCH_MS = 30_000;
const CONNECT_MS = 60_000; // includes answering a pairing prompt
const MEASURE_MS = 180_000;
/** Lets the arm recover before it's squeezed again. */
const REST_MS = 60_000;
/** No real measurement is this quick: it's a result left over from before. */
const TOO_SOON_MS = 5_000;
const COMMAND_MS = 3_000;
const KEEP_PACKETS = 12;

const PAIRING_HELP =
  "If this keeps happening, reset the cuff with a pin in its pinhole, forget QardioARM in iOS Settings → Bluetooth, and try again.";
const FAILED =
  "The cuff couldn't get a reading. Check the fit, sit still and try again. If it keeps happening, change the batteries, even if their level looks fine.";
const LOST = "Lost the cuff before it finished. Stay close to it and try again.";
const BLOCKED: Record<string, string> = {
  off: "Turn on Bluetooth in Control Centre or Settings to use your cuff.",
  unauthorized: "Allow Bluetooth for Cadence in iOS Settings → Cadence.",
  unsupported: "This device doesn't have the Bluetooth your cuff needs.",
};

const message = (e: unknown) => (e instanceof Error ? e.message : typeof e === "string" ? e : "Bluetooth error");
const hex = (bytes: readonly number[]) => bytes.map((b) => b.toString(16).padStart(2, "0")).join(" ");

/** Don't let an unanswered command hold up what comes after it. */
function inTime(work: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout>;
  const limit = new Promise<void>((_, reject) => {
    timer = setTimeout(() => reject(new Error("The cuff didn't answer")), COMMAND_MS);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

export function createCuffSession(ble: CuffBle) {
  let status: CuffStatus = {
    phase: "idle",
    pressure: null,
    battery: null,
    total: 1,
    readings: [],
    restUntil: null,
    result: null,
    error: null,
    raw: null,
  };
  const listeners = new Set<(s: CuffStatus) => void>();
  const set = (patch: Partial<CuffStatus>) => {
    status = { ...status, ...patch };
    for (const fn of listeners) fn(status);
  };

  // Bumped whenever a reading or set ends, so work left over from it can tell it's stale.
  let run = 0;
  let scanning = false;
  let current: string | null = null; // peripheral we're connecting or connected to
  let started: Promise<void> | null = null; // the start command, once sent
  let startedAt = 0;
  let left = 0; // readings still to attempt, counting the one under way
  let restedAt = 0; // when the arm will have had its rest
  let linked = false; // the cuff can fall asleep and drop off while resting
  let relinking: Promise<void> = Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ending: Promise<void> = Promise.resolve();

  const after = (ms: number, error: string) => {
    clearTimeout(timer);
    timer = setTimeout(() => void end({ error }), ms);
  };

  /** Finish, averaging what we have. Unless it's `done`, a cuff that was started is told to stop. */
  function end(patch: Partial<CuffStatus>, done = false): Promise<void> {
    if (status.phase === "idle" || status.phase === "stopping") return ending;
    run++;
    clearTimeout(timer);
    const id = current;
    const command = started;
    const wasScanning = scanning;
    current = null;
    started = null;
    scanning = false;
    linked = false;
    const deflate = !!command && !done;
    patch = { result: averageReadings(status.readings), ...patch };
    set({ phase: "stopping", pressure: null, restUntil: null, ...(deflate ? {} : { phase: "idle", ...patch }) });
    ending = (async () => {
      if (wasScanning) await ble.stopScan().catch(() => undefined);
      if (!id) return;
      if (deflate) {
        await inTime(command).catch(() => undefined); // never let Stop overtake Start
        try {
          await inTime(ble.stopCuff(id));
        } catch {
          patch = { ...patch, error: `${patch.error ? `${patch.error} ` : ""}The cuff may still be inflated. If it is, take the cuff off.` };
        }
      }
      // Also withdraws a connection request the cuff hasn't answered.
      await ble.disconnect(id).catch(() => undefined);
      if (deflate) set({ phase: "idle", ...patch });
    })();
    return ending;
  }

  async function connectTo(id: string): Promise<void> {
    const mine = run;
    current = id;
    set({ phase: "connecting" });
    after(CONNECT_MS, `Couldn't connect to the cuff. ${PAIRING_HELP}`);
    try {
      await ble.connect(id);
      if (mine !== run) return;
      const supported = await ble.open(id);
      if (mine !== run) return;
      if (!supported) {
        void end({ error: "This cuff isn't supported. Cadence works with the QardioArm (A100)." });
        return;
      }
      const battery = await ble.readBattery(id).catch(() => null);
      if (mine !== run) return;
      linked = true;
      set({ battery });
    } catch (e) {
      if (mine === run) void end({ error: `Couldn't start the cuff. (${message(e)}) ${PAIRING_HELP}` });
      return;
    }
    if (Date.now() < restedAt) rest();
    else await inflate(id);
  }

  async function inflate(id: string): Promise<void> {
    after(MEASURE_MS, "The cuff didn't finish. Check the fit and the batteries, then try again.");
    startedAt = Date.now();
    const command = (started = ble.startCuff(id));
    set({ phase: "measuring", restUntil: null, error: null });
    try {
      await command;
    } catch (e) {
      if (started === command) void end({ error: `Couldn't start the cuff. (${message(e)}) ${PAIRING_HELP}` });
    }
  }

  function rest(): void {
    set({ phase: "resting", pressure: null, restUntil: restedAt });
    clearTimeout(timer);
    timer = setTimeout(() => void next(), Math.max(0, restedAt - Date.now()));
  }

  /** The rest is over: start the next reading, on a new connection if need be. */
  async function next(): Promise<void> {
    const mine = run;
    const id = current;
    if (!id) return;
    if (!linked) {
      set({ phase: "connecting", restUntil: null });
      after(CONNECT_MS, `Couldn't connect to the cuff. ${PAIRING_HELP}`);
      await relinking;
      if (mine !== run) return;
    }
    await (linked ? inflate(id) : connectTo(id));
  }

  /** Reconnect during the rest, while the cuff is still awake. */
  async function relink(id: string): Promise<void> {
    const mine = run;
    try {
      await ble.connect(id);
      if (mine === run && (await ble.open(id)) && mine === run) linked = true;
    } catch {
      /* next() tries once more */
    }
  }

  function finished(reading: CuffReading): void {
    left--;
    restedAt = Date.now() + REST_MS;
    set({ readings: [...status.readings, reading] });
    if (!left) return void end({}, true);
    started = null; // it lets its own air out after a result
    rest();
  }

  function failed(): void {
    left--;
    restedAt = Date.now() + REST_MS;
    // With nothing good yet it's most likely the fit or the batteries: don't keep squeezing.
    if (!left || !status.readings.length) return void end({ error: FAILED });
    const mine = run;
    const id = current!;
    const command = started!;
    set({ error: "That reading didn't work, so it won't count." });
    rest();
    // `started` stays set until the cuff has taken the stop, so Stop would repeat it.
    inTime(command)
      .catch(() => undefined)
      .then(() => (mine === run ? inTime(ble.stopCuff(id)) : undefined))
      .then(
        () => {
          if (mine === run) started = null;
        },
        () => {
          if (mine === run) void end({ error: FAILED });
        },
      );
  }

  async function search(): Promise<void> {
    if (scanning || current) return;
    const mine = run;
    scanning = true;
    after(SEARCH_MS, "Couldn't find the cuff. Unwrap it to wake it, keep it close, and close any other app that uses it.");
    try {
      await ble.scan();
    } catch (e) {
      if (mine === run) void end({ error: `Couldn't search for the cuff. (${message(e)})` });
    }
  }

  const events: CuffEvents = {
    onRadio(state) {
      if (status.phase === "idle" || status.phase === "stopping") return;
      if (state === "on") void search();
      else if (BLOCKED[state]) void end({ error: BLOCKED[state] });
      // "unknown" and "resetting" are brief, but a connection doesn't survive them.
      else if (current) void end({ error: LOST });
    },
    onDiscover(p) {
      if (!scanning || !isQardioArm(p.name)) return;
      scanning = false;
      void ble.stopScan().catch(() => undefined);
      void connectTo(p.id);
    },
    onDisconnect(id) {
      if (id !== current) return;
      if (status.phase !== "resting") return void end({ error: LOST }, true);
      if (!linked) return; // already reconnecting
      linked = false;
      relinking = relink(id);
    },
    onPacket(id, bytes) {
      if (id !== current || !started || status.phase !== "measuring") return;
      const now = Date.now();
      set({ raw: [...(status.raw?.split("\n") ?? []), hex(bytes)].slice(-KEEP_PACKETS).join("\n") });
      const packet = parsePacket(bytes, now);
      if (packet?.kind === "live") set({ pressure: packet.pressure });
      else if (packet?.kind === "failed") failed();
      else if (packet?.kind === "result" && now - startedAt >= TOO_SOON_MS) finished(packet.reading);
    },
  };

  async function begin(): Promise<void> {
    set({ phase: "searching", result: null, error: null, raw: null });
    const mine = run;
    await ending; // the last disconnect, so it isn't mistaken for this one's
    if (mine !== run) return;
    try {
      const state = await ble.init(events);
      if (mine === run) events.onRadio(state);
    } catch (e) {
      if (mine === run) void end({ error: `Bluetooth isn't available in this build of Cadence. (${message(e)})` });
    }
  }

  return {
    status: () => status,
    subscribe(fn: (s: CuffStatus) => void): () => void {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    /** Find the cuff and take one reading or several. Replaces an unsaved result. */
    async measure(total = 1): Promise<void> {
      if (status.phase !== "idle") return;
      left = total;
      restedAt = 0;
      set({ total, readings: [] });
      await begin();
    },
    /** Take the readings a set is still missing, and average them in. */
    async resume(): Promise<void> {
      if (status.phase !== "idle" || !status.readings.length || status.readings.length >= status.total) return;
      left = status.total - status.readings.length;
      await begin();
    },
    /** Stop at any point. Keeps the readings already finished. */
    stop: () => end({ error: null }),
    /** Drop the result, once saved or discarded. */
    clear: () => set({ readings: [], result: null, error: null, raw: null }),
  };
}
