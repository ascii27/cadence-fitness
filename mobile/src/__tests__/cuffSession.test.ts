import { createCuffSession, type CuffBle, type CuffEvents } from "@/lib/cuff/session";

const LIVE = [0x00, 150, 0, 0, 0, 0, 0];
const FINAL = [0x14, 120, 0, 80, 0, 93, 0, 72, 0, 0, 0];
const FAILED = [0x14, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0];

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

function setup() {
  let ev: CuffEvents;
  const ble = {
    state: "on",
    init: jest.fn(async (e: CuffEvents): Promise<string> => {
      ev = e;
      return ble.state;
    }),
    scan: jest.fn(async () => undefined),
    stopScan: jest.fn(async () => undefined),
    connect: jest.fn(async (): Promise<void> => undefined),
    disconnect: jest.fn(async () => undefined),
    open: jest.fn(async (): Promise<boolean> => true),
    readBattery: jest.fn(async () => 91 as number | null),
    startCuff: jest.fn(async (): Promise<void> => undefined),
    stopCuff: jest.fn(async (): Promise<void> => undefined),
  };
  const session = createCuffSession(ble as CuffBle);
  const emit = async (fn: (e: CuffEvents) => void) => {
    fn(ev);
    await flush();
  };
  const found = () => emit((e) => e.onDiscover({ id: "C1", name: "QardioARM" }));
  const packet = (b: number[], id = "C1") => emit((e) => e.onPacket(id, b));
  const measuring = async () => {
    await session.measure();
    await found();
    await jest.advanceTimersByTimeAsync(10_000);
  };
  return { ble, session, emit, found, packet, measuring };
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it("finds the cuff, starts it, shows live pressure and lets go once it has a result", async () => {
  const t = setup();
  await t.session.measure();
  expect(t.session.status().phase).toBe("searching");
  await t.emit((e) => e.onDiscover({ id: "S1", name: "QardioBase2" }));
  expect(t.ble.connect).not.toHaveBeenCalled();
  await t.found();
  expect(t.ble.startCuff).toHaveBeenCalledWith("C1");
  expect(t.session.status()).toMatchObject({ phase: "measuring", battery: 91 });
  await t.packet(LIVE);
  expect(t.session.status().pressure).toBe(150);
  await jest.advanceTimersByTimeAsync(20_000);
  await t.packet(FINAL);
  expect(t.session.status()).toMatchObject({ phase: "idle", pressure: null, error: null, result: { systolic: 120, diastolic: 80, pulse: 72 } });
  expect(t.ble.stopCuff).not.toHaveBeenCalled();
  expect(t.ble.disconnect).toHaveBeenCalledWith("C1");
});

it("never takes an old result for this one", async () => {
  const t = setup();
  let subscribed: (v: boolean) => void;
  t.ble.open.mockImplementationOnce(() => new Promise((r) => (subscribed = r)));
  await t.session.measure();
  await t.found();
  await t.packet(FINAL); // sent on subscribing, before we asked for a reading
  subscribed!(true);
  await flush();
  await t.packet(FINAL); // too soon after starting to be real
  expect(t.session.status()).toMatchObject({ phase: "measuring", result: null });
});

it("Stop deflates the cuff before disconnecting", async () => {
  const t = setup();
  await t.measuring();
  await t.session.stop();
  expect(t.ble.stopCuff).toHaveBeenCalledWith("C1");
  expect(t.ble.stopCuff.mock.invocationCallOrder[0]).toBeLessThan(t.ble.disconnect.mock.invocationCallOrder[0]);
  expect(t.session.status()).toMatchObject({ phase: "idle", error: null, result: null });
});

it("Stop pressed while the start command is in flight still stops the cuff", async () => {
  const t = setup();
  let started: () => void;
  t.ble.startCuff.mockImplementationOnce(() => new Promise<void>((r) => (started = r)));
  await t.session.measure();
  await t.found();
  const stopping = t.session.stop();
  started!();
  await stopping;
  expect(t.ble.stopCuff).toHaveBeenCalledWith("C1");
  expect(t.session.status().phase).toBe("idle");
});

it("says so if the cuff didn't take the stop command", async () => {
  const t = setup();
  await t.measuring();
  t.ble.stopCuff.mockRejectedValueOnce(new Error("gone"));
  await t.session.stop();
  expect(t.session.status().error).toMatch(/take the cuff off/i);
  expect(t.ble.disconnect).toHaveBeenCalled();
});

it("reports a failed reading and keeps nothing", async () => {
  const t = setup();
  await t.measuring();
  await t.packet(FAILED);
  expect(t.session.status()).toMatchObject({ phase: "idle", result: null });
  expect(t.session.status().error).toMatch(/batteries/);
  expect(t.session.status().raw).toContain("14 ff 00");
});

it("gives up and stops the cuff if no result ever comes", async () => {
  const t = setup();
  await t.measuring();
  await jest.advanceTimersByTimeAsync(180_000);
  expect(t.ble.stopCuff).toHaveBeenCalled();
  expect(t.session.status()).toMatchObject({ phase: "idle", error: expect.stringMatching(/didn't finish/) });
});

it("gives up looking after 30 seconds", async () => {
  const t = setup();
  await t.session.measure();
  await jest.advanceTimersByTimeAsync(30_000);
  expect(t.ble.stopScan).toHaveBeenCalled();
  expect(t.session.status()).toMatchObject({ phase: "idle", error: expect.stringMatching(/Couldn't find the cuff/) });
});

it("doesn't wait forever to connect", async () => {
  const t = setup();
  t.ble.connect.mockImplementationOnce(() => new Promise(() => undefined));
  await t.session.measure();
  await t.found();
  await jest.advanceTimersByTimeAsync(60_000);
  expect(t.ble.disconnect).toHaveBeenCalledWith("C1");
  expect(t.session.status()).toMatchObject({ phase: "idle", error: expect.stringMatching(/pinhole/) });
});

it("reports a lost connection, ignoring other devices", async () => {
  const t = setup();
  await t.measuring();
  await t.emit((e) => e.onDisconnect("S1"));
  await t.packet(FINAL, "S1");
  expect(t.session.status().phase).toBe("measuring");
  await t.emit((e) => e.onDisconnect("C1"));
  expect(t.session.status()).toMatchObject({ phase: "idle", error: expect.stringMatching(/Lost the cuff/) });
});

it("waits for Bluetooth to settle, and explains when it's off", async () => {
  const t = setup();
  t.ble.state = "unknown";
  await t.session.measure();
  expect(t.ble.scan).not.toHaveBeenCalled();
  await t.emit((e) => e.onRadio("on"));
  expect(t.ble.scan).toHaveBeenCalledTimes(1);
  await t.emit((e) => e.onRadio("off"));
  expect(t.session.status()).toMatchObject({ phase: "idle", error: expect.stringMatching(/Turn on Bluetooth/) });
});

it("ignores a second tap and clears a result on request", async () => {
  const t = setup();
  await t.measuring();
  await t.session.measure();
  expect(t.ble.scan).toHaveBeenCalledTimes(1);
  await t.packet(FINAL);
  t.session.clear();
  expect(t.session.status()).toMatchObject({ result: null, raw: null });
});
