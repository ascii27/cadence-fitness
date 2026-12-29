import { averageReadings, isQardioArm, parsePacket } from "@/lib/cuff/protocol";

const AT = 1_800_000_000_000;
// flags, systolic, diastolic, mean (each little-endian), then optional fields
const live = (mmHg: number) => [0x00, mmHg, 0, 0, 0, 0, 0];
const final = (sys: number, dia: number, pulse: number, status = 0) => [0x14, sys, 0, dia, 0, 93, 0, pulse, 0, status, 0];

describe("cuff packets", () => {
  it("reads a finished measurement", () => {
    expect(parsePacket(final(120, 80, 72), AT)).toEqual({
      kind: "result",
      reading: { key: String(AT), systolic: 120, diastolic: 80, pulse: 72, moved: false, irregular: false, at: AT },
    });
  });

  it("treats a packet without pulse or status as live pressure, however plausible it looks", () => {
    expect(parsePacket(live(150), AT)).toEqual({ kind: "live", pressure: 150 });
    expect(parsePacket([0x00, 120, 0, 80, 0, 93, 0], AT)).toEqual({ kind: "live", pressure: 120 });
  });

  it("finds the pulse after a timestamp", () => {
    const p = [0x06, 120, 0, 80, 0, 93, 0, 0xea, 0x07, 12, 27, 9, 0, 0, 65, 0];
    expect(parsePacket(p, AT)).toMatchObject({ kind: "result", reading: { pulse: 65 } });
  });

  it("decodes exponents and converts kPa", () => {
    // 1200 x 10^-1 mmHg = 120
    expect(parsePacket([0x04, 0xb0, 0xf4, 80, 0, 93, 0, 72, 0], AT)).toMatchObject({ reading: { systolic: 120 } });
    // 16.0 / 10.7 kPa = 120 / 80
    expect(parsePacket([0x05, 0xa0, 0xf0, 0x6b, 0xf0, 0x7c, 0xf0, 72, 0], AT)).toMatchObject({ reading: { systolic: 120, diastolic: 80 } });
  });

  it("passes on what the cuff noticed", () => {
    expect(parsePacket(final(120, 80, 72, 0b001), AT)).toMatchObject({ reading: { moved: true, irregular: false } });
    expect(parsePacket(final(120, 80, 72, 0b100), AT)).toMatchObject({ reading: { moved: false, irregular: true } });
  });

  it.each([
    ["the cuff's own failure code", final(255, 0, 0)],
    ["diastolic at or above systolic", final(90, 90, 70)],
    ["a systolic Cadence can't store", final(50, 45, 70)],
    ["a diastolic Cadence can't store", final(200, 170, 70)],
    ["a not-a-number systolic", [0x14, 0xff, 0x07, 80, 0, 93, 0, 72, 0, 0, 0]],
  ])("fails %s", (_, bytes) => {
    expect(parsePacket(bytes, AT)).toEqual({ kind: "failed" });
  });

  it("keeps the pressure when only the pulse is missing", () => {
    expect(parsePacket(final(120, 80, 0), AT)).toMatchObject({ kind: "result", reading: { pulse: null } });
  });

  it("rejects cut-off packets", () => {
    expect(parsePacket([], AT)).toBeNull();
    expect(parsePacket([0x14, 120, 0, 80, 0, 93, 0, 72], AT)).toBeNull();
  });
});

it("recognises only the cuff", () => {
  expect(isQardioArm("QardioARM")).toBe(true);
  expect(isQardioArm("QardioBase2")).toBe(false);
  expect(isQardioArm(null)).toBe(false);
});

it("averages readings, using the pulses it has and passing on any warning", () => {
  const r = { key: "1", systolic: 120, diastolic: 80, pulse: 70, moved: false, irregular: false, at: 1 };
  expect(averageReadings([])).toBeNull();
  expect(averageReadings([r])).toEqual(r);
  expect(averageReadings([r, { ...r, key: "2", at: 2, systolic: 125, diastolic: 83, pulse: null, irregular: true }, { ...r, key: "3", at: 3, pulse: 75 }])).toEqual({
    key: "3", at: 3, systolic: 122, diastolic: 81, pulse: 73, moved: false, irregular: true,
  });
});
