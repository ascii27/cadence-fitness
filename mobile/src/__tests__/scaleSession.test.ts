import { createScaleSession, type BleEvents, type ScaleBle } from "@/lib/scale/session";

/** A scale and radio we drive by hand, standing in for the native module. */
function fakeBle() {
  let ev: BleEvents;
  let finishConnect: (() => void) | null = null;
  const ble = {
    state: "on",
    scaleState: 0,
    services: true,
    payload: [1, 2, 3],
    init: jest.fn(async (e: BleEvents): Promise<string> => {
      ev = e;
      return ble.state;
    }),
    scan: jest.fn(async () => undefined),
    stopScan: jest.fn(async () => undefined),
    connect: jest.fn(() => new Promise<void>((r) => (finishConnect = r))),
    disconnect: jest.fn(async () => undefined),
    open: jest.fn(async (): Promise<boolean> => ble.services),
    readState: jest.fn(async (): Promise<number> => ble.scaleState),
    readResult: jest.fn(async (): Promise<number[]> => ble.payload),
    readBattery: jest.fn(async () => 80 as number | null),
  };
  return {
    ble: ble as typeof ble & ScaleBle,
    wake: async () => {
      finishConnect?.();
      await flush();
    },
    emit: async (fn: (e: BleEvents) => void) => {
      fn(ev);
      await flush();
    },
  };
}
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

function setup() {
  const f = fakeBle();
  const onResult = jest.fn();
  const onPaired = jest.fn();
  const session = createScaleSession(f.ble, { onResult, onPaired });
  return { ...f, onResult, onPaired, session };
}

it("waits for a known scale to wake, then reads a result that was already there", async () => {
  const t = setup();
  t.ble.scaleState = 6;
  await t.session.start("P1");
  expect(t.session.status().phase).toBe("waiting");
  await t.wake();
  expect(t.onResult).toHaveBeenCalledWith([1, 2, 3]);
  expect(t.session.status()).toMatchObject({ phase: "connected", battery: 80 });
});

it("follows a live weigh-in", async () => {
  const t = setup();
  await t.session.start("P1");
  await t.wake();
  expect(t.onResult).not.toHaveBeenCalled();
  await t.emit((e) => e.onScaleState("P1", 3));
  expect(t.session.status().phase).toBe("measuring");
  await t.emit((e) => e.onScaleState("P1", 6));
  expect(t.onResult).toHaveBeenCalledTimes(1);
});

it("retries a failed read once, after a second", async () => {
  const t = setup();
  t.ble.readResult.mockRejectedValueOnce(new Error("busy"));
  await t.session.start("P1");
  await t.wake();
  await t.emit((e) => e.onScaleState("P1", 6));
  expect(t.onResult).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(1000);
  expect(t.onResult).toHaveBeenCalledTimes(1);
});

it("says so when a result can't be read at all", async () => {
  const t = setup();
  t.ble.readResult.mockRejectedValue("gone");
  await t.session.start("P1");
  await t.wake();
  await t.emit((e) => e.onScaleState("P1", 6));
  await jest.advanceTimersByTimeAsync(1000);
  expect(t.session.status().error).toMatch(/couldn't read/i);
});

it("waits for the scale again after it goes to sleep", async () => {
  const t = setup();
  await t.session.start("P1");
  await t.wake();
  await t.emit((e) => e.onDisconnect("P1"));
  expect(t.session.status().phase).toBe("waiting");
  await jest.advanceTimersByTimeAsync(2000);
  expect(t.ble.connect).toHaveBeenCalledTimes(2);
});

it("pairs with the first QardioBase it finds", async () => {
  const t = setup();
  await t.session.pair();
  await t.emit((e) => e.onDiscover({ id: "CUFF", name: "QardioARM" }));
  expect(t.ble.connect).not.toHaveBeenCalled();
  await t.emit((e) => e.onDiscover({ id: "P1", name: "QardioBase2" }));
  expect(t.ble.connect).toHaveBeenCalledWith("P1");
  await t.wake();
  expect(t.onPaired).toHaveBeenCalledWith({ id: "P1", name: "QardioBase2" });
});

it("gives up looking after a minute with advice", async () => {
  const t = setup();
  await t.session.pair();
  await jest.advanceTimersByTimeAsync(60_000);
  expect(t.ble.stopScan).toHaveBeenCalled();
  expect(t.session.status()).toMatchObject({ phase: "off", error: expect.stringMatching(/step on/i) });
});

it("refuses a scale without the Qardio service", async () => {
  const t = setup();
  t.ble.services = false;
  await t.session.pair();
  await t.emit((e) => e.onDiscover({ id: "P1", name: "QardioBaseX" }));
  await t.wake();
  expect(t.onPaired).not.toHaveBeenCalled();
  expect(t.ble.disconnect).toHaveBeenCalledWith("P1");
  expect(t.session.status().error).toMatch(/isn't supported/i);
});

it.each([
  ["off", /turn on bluetooth/i],
  ["unauthorized", /allow bluetooth/i],
])("explains what to do when Bluetooth is %s, and recovers when it's on", async (state, message) => {
  const t = setup();
  t.ble.state = state;
  await t.session.start("P1");
  expect(t.session.status()).toMatchObject({ phase: "blocked", error: expect.stringMatching(message) });
  expect(t.ble.connect).not.toHaveBeenCalled();
  await t.emit((e) => e.onRadio("on"));
  expect(t.ble.connect).toHaveBeenCalledWith("P1");
  expect(t.session.status().error).toBeNull();
});

it("ignores a connection that completes after it was stopped", async () => {
  const t = setup();
  t.ble.scaleState = 6;
  await t.session.start("P1");
  await t.session.stop();
  expect(t.ble.disconnect).toHaveBeenCalledWith("P1");
  await t.wake();
  expect(t.onResult).not.toHaveBeenCalled();
  expect(t.session.status().phase).toBe("off");
});

it("starting twice doesn't connect twice", async () => {
  const t = setup();
  await t.session.start("P1");
  await t.session.start("P1");
  expect(t.ble.connect).toHaveBeenCalledTimes(1);
});

it("can still find the scale if Bluetooth was switched off halfway through pairing", async () => {
  const t = setup();
  await t.session.pair();
  await t.emit((e) => e.onDiscover({ id: "P1", name: "QardioBase2" }));
  await t.emit((e) => e.onRadio("off"));
  await t.emit((e) => e.onRadio("on"));
  await t.emit((e) => e.onDiscover({ id: "P1", name: "QardioBase2" }));
  expect(t.ble.connect).toHaveBeenCalledTimes(2);
  await t.wake();
  expect(t.onPaired).toHaveBeenCalledTimes(1);
});

it("retries a cancelled connection quietly, and only complains if it keeps failing", async () => {
  const t = setup();
  t.ble.connect.mockRejectedValueOnce("Peripheral did disconnect").mockRejectedValueOnce("Could not find peripheral");
  await t.session.start("P1");
  await flush();
  expect(t.session.status()).toMatchObject({ phase: "waiting", error: null });
  await jest.advanceTimersByTimeAsync(2000);
  expect(t.ble.connect).toHaveBeenCalledTimes(2);
  expect(t.session.status().error).toMatch(/couldn't connect/i);
  await jest.advanceTimersByTimeAsync(10_000);
  expect(t.ble.connect).toHaveBeenCalledTimes(3);
});
