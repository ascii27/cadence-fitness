/**
 * QardioArm (A100): what the cuff sends and how to judge it. It uses the
 * standard Bluetooth blood pressure format plus its own start/stop control.
 * Pure functions only; Bluetooth lives in native.ts.
 */

export const BP_SERVICE = "1810";
export const MEASUREMENT_CHAR = "2A35";
export const CONTROL_CHAR = "583CB5B3-875D-40ED-9098-C39EB0C1983D";
export const START = [0xf1, 0x01];
export const STOP = [0xf1, 0x02];

export interface CuffReading {
  /** Unique per reading; saving the same key again replaces it in Health. */
  key: string;
  systolic: number;
  diastolic: number;
  pulse: number | null;
  /** The cuff noticed movement. */
  moved: boolean;
  /** The cuff noticed an irregular pulse. */
  irregular: boolean;
  /** Epoch ms, by the phone's clock. */
  at: number;
}

export type CuffPacket = { kind: "live"; pressure: number } | { kind: "result"; reading: CuffReading } | { kind: "failed" };

const KPA_TO_MMHG = 7.50062;
const FLAG_KPA = 0x01;
const FLAG_TIME = 0x02;
const FLAG_PULSE = 0x04;
const FLAG_USER = 0x08;
const FLAG_STATUS = 0x10;

// The backend's limits: anything we accept here must also reach Cadence.
const within = (n: number | null, min: number, max: number): n is number => n != null && n >= min && n <= max;

/** One reading standing for several: rounded means, dated by the last. Null for none. */
export function averageReadings(readings: readonly CuffReading[]): CuffReading | null {
  const last = readings.at(-1);
  if (!last) return null;
  const mean = (ns: number[]) => Math.round(ns.reduce((a, b) => a + b, 0) / ns.length);
  const pulses = readings.flatMap((r) => (r.pulse == null ? [] : [r.pulse]));
  return {
    key: last.key,
    at: last.at,
    systolic: mean(readings.map((r) => r.systolic)),
    diastolic: mean(readings.map((r) => r.diastolic)),
    pulse: pulses.length ? mean(pulses) : null,
    moved: readings.some((r) => r.moved),
    irregular: readings.some((r) => r.irregular),
  };
}

export function isQardioArm(name: string | null | undefined): boolean {
  return !!name && name.toLowerCase().includes("qardioarm");
}

/** IEEE 11073 16-bit float: 4-bit exponent, 12-bit mantissa. Null for its not-a-number codes. */
function sfloat(lo: number, hi: number): number | null {
  const raw = lo | (hi << 8);
  const m = raw & 0x0fff;
  if (m >= 0x07fe && m <= 0x0802) return null;
  const e = raw >> 12;
  return (m >= 0x0800 ? m - 0x1000 : m) * 10 ** (e >= 8 ? e - 16 : e);
}

/**
 * While measuring, packets carry only the pressure in the cuff; the final one
 * adds the pulse and status. Null when the packet is cut off.
 */
export function parsePacket(bytes: readonly number[], now: number): CuffPacket | null {
  if (bytes.length < 7) return null;
  const flags = bytes[0];
  const pressure = (i: number) => {
    const v = sfloat(bytes[i], bytes[i + 1]);
    return v == null ? null : Math.round(flags & FLAG_KPA ? v * KPA_TO_MMHG : v);
  };
  const systolic = pressure(1);
  const diastolic = pressure(3);
  if (!(flags & (FLAG_PULSE | FLAG_STATUS))) return systolic == null ? null : { kind: "live", pressure: systolic };

  let i = 7 + (flags & FLAG_TIME ? 7 : 0);
  let pulse: number | null = null;
  if (flags & FLAG_PULSE) {
    if (bytes.length < i + 2) return null;
    pulse = sfloat(bytes[i], bytes[i + 1]);
    i += 2;
  }
  if (flags & FLAG_USER) i += 1;
  let status = 0;
  if (flags & FLAG_STATUS) {
    if (bytes.length < i + 2) return null;
    status = bytes[i] | (bytes[i + 1] << 8);
  }

  if (!within(systolic, 60, 260) || !within(diastolic, 40, 160) || systolic <= diastolic) return { kind: "failed" };
  return {
    kind: "result",
    reading: {
      key: String(now),
      systolic,
      diastolic,
      pulse: within(pulse, 30, 220) ? Math.round(pulse) : null,
      moved: !!(status & 0x01),
      irregular: !!(status & 0x04),
      at: now,
    },
  };
}
