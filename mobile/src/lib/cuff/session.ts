/**
 * One blood pressure reading, from finding the cuff to letting it go. The app
 * drives the pump, so every way out of a reading that isn't a result also
 * tells the cuff to stop. The radio is injected (see native.ts).
 */
import { isQardioArm, parsePacket, type CuffReading } from "./protocol";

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

export type CuffPhase = "idle" | "searching" | "connecting" | "measuring" | "stopping";

export interface CuffStatus {
  phase: CuffPhase;
  /** Pressure in the cuff right now, mmHg. */
  pressure: number | null;
  battery: number | null;
  /** A finished reading nobody has saved or discarded yet. */
  result: CuffReading | null;
  error: string | null;
  /** The last packets as sent (hex), for checking the protocol. */
  raw: string | null;
}

const SEARCH_MS = 30_000;
const CONNECT_MS = 60_000; // includes answering a pairing prompt
const MEASURE_MS = 180_000;
/** No real measurement is this quick: it's a result left over from before. */
const TOO_SOON_MS = 5_000;
const COMMAND_MS = 3_000;
const KEEP_PACKETS = 12;

const PAIRING_HELP =
  "If this keeps happening, reset the cuff with a pin in its pinhole, forget QardioARM in iOS Settings → Bluetooth, and try again.";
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
  let status: CuffStatus = { phase: "idle", pressure: null, battery: null, result: null, error: null, raw: null };
  const listeners = new Set<(s: CuffStatus) => void>();
  const set = (patch: Partial<CuffStatus>) => {
    status = { ...status, ...patch };
    for (const fn of listeners) fn(status);
  };

  // Bumped whenever a reading ends, so work left over from it can tell it's stale.
  let run = 0;
  let scanning = false;
  let current: string | null = null; // peripheral we're connecting or connected to
  let started: Promise<void> | null = null; // the start command, once sent
  let startedAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ending: Promise<void> = Promise.resolve();

  const after = (ms: number, error: string) => {
    clearTimeout(timer);
    timer = setTimeout(() => void end({ error }), ms);
  };

  /** Finish this reading. Unless it's `done`, a cuff that was started is told to stop. */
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
    const deflate = !!command && !done;
    set(deflate ? { phase: "stopping", pressure: null } : { phase: "idle", pressure: null, ...patch });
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
      after(MEASURE_MS, "The cuff didn't finish. Check the fit and the batteries, then try again.");
      startedAt = Date.now();
      started = ble.startCuff(id);
      set({ phase: "measuring", battery });
      await started;
    } catch (e) {
      if (mine === run) void end({ error: `Couldn't start the cuff. (${message(e)}) ${PAIRING_HELP}` });
    }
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
      if (id === current) void end({ error: LOST }, true);
    },
    onPacket(id, bytes) {
      if (id !== current || !started) return;
      const now = Date.now();
      set({ raw: [...(status.raw?.split("\n") ?? []), hex(bytes)].slice(-KEEP_PACKETS).join("\n") });
      const packet = parsePacket(bytes, now);
      if (packet?.kind === "live") set({ pressure: packet.pressure });
      else if (packet?.kind === "failed") {
        void end({
          error:
            "The cuff couldn't get a reading. Check the fit, sit still and try again. If it keeps happening, change the batteries, even if their level looks fine.",
        });
      } else if (packet?.kind === "result" && now - startedAt >= TOO_SOON_MS) void end({ result: packet.reading }, true);
    },
  };

  return {
    status: () => status,
    subscribe(fn: (s: CuffStatus) => void): () => void {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    /** Find the cuff and take a reading. Replaces an unsaved result. */
    async measure(): Promise<void> {
      if (status.phase !== "idle") return;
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
    },
    /** Stop at any point. Keeps a finished result. */
    stop: () => end({ error: null }),
    /** Drop the result, once saved or discarded. */
    clear: () => set({ result: null, error: null, raw: null }),
  };
}
