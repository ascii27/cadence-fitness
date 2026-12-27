/**
 * The Bluetooth conversation with the scale. It sleeps except around a
 * weigh-in, so for a known scale we leave a connection request open and iOS
 * completes it when the scale wakes. The radio is injected (see native.ts).
 */
import { isQardioBase, STATE_MEASURING, STATE_RESULT_READY } from "./protocol";
import type { ScaleDevice } from "./store";

export interface BleEvents {
  onRadio: (state: string) => void;
  onDiscover: (p: { id: string; name?: string | null }) => void;
  onDisconnect: (id: string) => void;
  onScaleState: (id: string, state: number) => void;
}

export interface ScaleBle {
  /** Start the radio (asks for permission the first time) and return its state. */
  init: (events: BleEvents) => Promise<string>;
  scan: () => Promise<void>;
  stopScan: () => Promise<void>;
  /** Resolves when the peripheral connects, however long that takes. */
  connect: (id: string) => Promise<void>;
  disconnect: (id: string) => Promise<void>;
  /** Discover services and subscribe to state. False if it isn't a scale we know. */
  open: (id: string) => Promise<boolean>;
  readState: (id: string) => Promise<number>;
  readResult: (id: string) => Promise<number[]>;
  readBattery: (id: string) => Promise<number | null>;
}

export type ScalePhase = "off" | "blocked" | "searching" | "waiting" | "connected" | "measuring";

export interface ScaleStatus {
  phase: ScalePhase;
  battery: number | null;
  error: string | null;
}

interface Handlers {
  onResult: (bytes: number[]) => void;
  onPaired: (device: ScaleDevice) => void;
}

const PAIR_TIMEOUT_MS = 60_000;
const RECONNECT_MS = 2_000;
const RETRY_CONNECT_MS = 10_000;
const REREAD_MS = 1_000;

const BLOCKED: Record<string, string> = {
  off: "Turn on Bluetooth in Control Centre or Settings to use your scale.",
  unauthorized: "Allow Bluetooth for Cadence in iOS Settings → Cadence.",
  unsupported: "This device doesn't have the Bluetooth your scale needs.",
};

const message = (e: unknown) => (e instanceof Error ? e.message : typeof e === "string" ? e : "Bluetooth error");
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function createScaleSession(ble: ScaleBle, handlers: Handlers) {
  let status: ScaleStatus = { phase: "off", battery: null, error: null };
  const listeners = new Set<(s: ScaleStatus) => void>();
  const set = (patch: Partial<ScaleStatus>) => {
    status = { ...status, ...patch };
    for (const fn of listeners) fn(status);
  };

  // Bumped by every start/stop, so work left over from before can tell it's stale.
  let run = 0;
  let target: { id: string } | "any" | null = null;
  let begun = false; // scanning or connecting for this run
  let current: string | null = null; // peripheral we're connecting or connected to
  let linked = false;
  let reading = false;
  let gotResult = false;
  let failures = 0; // connection attempts in a row
  let timer: ReturnType<typeof setTimeout> | undefined;

  const later = (ms: number, fn: () => void) => {
    clearTimeout(timer);
    const mine = run;
    timer = setTimeout(() => {
      if (mine === run) fn();
    }, ms);
  };

  async function readResult(id: string): Promise<void> {
    if (reading) return;
    reading = true;
    const mine = run;
    try {
      let bytes: number[];
      try {
        bytes = await ble.readResult(id);
      } catch {
        if (gotResult) return; // it often drops the link once the result has been read
        await sleep(REREAD_MS);
        if (mine !== run) return;
        bytes = await ble.readResult(id);
      }
      if (mine !== run) return;
      gotResult = true;
      set({ error: null });
      handlers.onResult(bytes);
    } catch (e) {
      if (mine === run) set({ error: `Couldn't read the weigh-in. Step on again. (${message(e)})` });
    } finally {
      reading = false;
    }
  }

  function onScaleState(id: string, state: number): void {
    if (id !== current || !linked) return;
    if (state === STATE_MEASURING) {
      gotResult = false;
      set({ phase: "measuring", error: null });
      return;
    }
    set({ phase: "connected" });
    if (state === STATE_RESULT_READY) void readResult(id);
  }

  async function connectTo(device: ScaleDevice, pairing: boolean): Promise<void> {
    const mine = run;
    current = device.id;
    linked = false;
    set({ phase: pairing ? "searching" : "waiting" });
    try {
      await ble.connect(device.id);
      if (mine !== run) return;
      linked = true;
      failures = 0;
      gotResult = false;
      const supported = await ble.open(device.id);
      if (mine !== run) return;
      if (!supported) {
        await stop();
        set({ error: "This scale isn't supported. Cadence works with the QardioBase 2 (B200)." });
        return;
      }
      if (pairing) {
        target = { id: device.id };
        handlers.onPaired(device);
      }
      set({ phase: "connected", error: null });
      // The weigh-in may have finished while we were connecting.
      const state = await ble.readState(device.id);
      if (mine !== run) return;
      onScaleState(device.id, state);
      const battery = await ble.readBattery(device.id).catch(() => null);
      if (mine === run) set({ battery });
    } catch (e) {
      if (mine !== run) return;
      if (!linked) {
        // Leaving the app and coming straight back can cancel the new request
        // along with the old one, so the first failure is retried quietly.
        failures++;
        if (failures > 1) set({ error: `Couldn't connect to the scale. (${message(e)})` });
        later(failures > 1 ? RETRY_CONNECT_MS : RECONNECT_MS, () => void connectTo(device, pairing));
        return;
      }
      // Linked, then dropped: onDisconnect reconnects.
      set({ error: `Lost the scale. Step on again. (${message(e)})` });
    }
  }

  async function begin(): Promise<void> {
    if (begun || !target) return;
    begun = true;
    set({ error: null });
    if (target !== "any") {
      void connectTo({ id: target.id, name: "" }, false);
      return;
    }
    set({ phase: "searching" });
    later(PAIR_TIMEOUT_MS, () => {
      void stop().then(() => set({ error: "Couldn't find the scale. Step on it to wake it, stay close, and try again." }));
    });
    const mine = run;
    try {
      await ble.scan();
    } catch (e) {
      if (mine !== run) return;
      await stop();
      set({ error: `Couldn't search for the scale. (${message(e)})` });
    }
  }

  function onRadio(state: string): void {
    if (!target) return;
    if (state === "on") {
      void begin();
      return;
    }
    run++; // connections don't survive the radio going away
    begun = false;
    current = null;
    linked = false;
    clearTimeout(timer);
    // "unknown" and "resetting" are brief; a real state follows.
    if (BLOCKED[state]) set({ phase: "blocked", error: BLOCKED[state] });
  }

  const events: BleEvents = {
    onRadio,
    onScaleState,
    onDiscover: (p) => {
      if (target !== "any" || current || !isQardioBase(p.name)) return;
      clearTimeout(timer);
      current = p.id;
      void ble.stopScan().catch(() => undefined);
      void connectTo({ id: p.id, name: p.name! }, true);
    },
    onDisconnect: (id) => {
      if (id !== current || !linked || !target) return;
      linked = false;
      set({ phase: target === "any" ? "searching" : "waiting" });
      later(RECONNECT_MS, () => void connectTo({ id, name: "QardioBase" }, target === "any"));
    },
  };

  async function launch(next: { id: string } | "any"): Promise<void> {
    await stop();
    const mine = run;
    target = next;
    set({ phase: next === "any" ? "searching" : "waiting", error: null });
    try {
      const state = await ble.init(events);
      if (mine === run) onRadio(state);
    } catch (e) {
      if (mine === run) set({ phase: "blocked", error: `Bluetooth isn't available in this build of Cadence. (${message(e)})` });
    }
  }

  async function stop(): Promise<void> {
    run++;
    clearTimeout(timer);
    const id = current;
    const scanning = target === "any" && begun;
    target = null;
    begun = false;
    current = null;
    linked = false;
    failures = 0;
    set({ phase: "off", error: null });
    // Also withdraws a connection request the scale hasn't answered.
    if (id) await ble.disconnect(id).catch(() => undefined);
    else if (scanning) await ble.stopScan().catch(() => undefined);
  }

  return {
    status: () => status,
    subscribe(fn: (s: ScaleStatus) => void): () => void {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    /** Listen for a scale we already know. */
    start: async (id: string): Promise<void> => {
      if (target && target !== "any" && target.id === id) return;
      await launch({ id });
    },
    /** Look for a new scale. */
    pair: () => launch("any"),
    stop,
  };
}
