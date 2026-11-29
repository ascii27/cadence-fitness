import {
  buildVitalsImport,
  decideSessionWrite,
  externalWorkouts,
  HK_ACTIVITY,
  latestPerDay,
  sleepMinutesForMorning,
  syncDates,
  workoutActivityFor,
  workoutWindow,
  type PlainSleep,
  type PlainWorkout,
} from "@/lib/healthkit/mapping";

const at = (iso: string, hh: number, mm = 0) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d, hh, mm);
};
const sleep = (startDay: string, sh: number, sm: number, endDay: string, eh: number, em: number, value: number): PlainSleep => ({
  startDate: at(startDay, sh, sm),
  endDate: at(endDay, eh, em),
  value,
});

describe("sleepMinutesForMorning", () => {
  it("sums asleep stages for the night ending that morning", () => {
    const samples = [
      sleep("2026-07-09", 23, 0, "2026-07-10", 1, 0, 3), // core 120
      sleep("2026-07-10", 1, 0, "2026-07-10", 2, 0, 4), // deep 60
      sleep("2026-07-10", 2, 0, "2026-07-10", 2, 30, 2), // awake — excluded
      sleep("2026-07-10", 2, 30, "2026-07-10", 6, 30, 5), // REM 240
      sleep("2026-07-09", 22, 30, "2026-07-10", 7, 0, 0), // in bed — excluded
    ];
    expect(sleepMinutesForMorning(samples, "2026-07-10")).toBe(420);
  });

  it("counts overlapping sources (Watch + iPhone) once", () => {
    const samples = [
      sleep("2026-07-09", 23, 0, "2026-07-10", 6, 0, 1),
      sleep("2026-07-10", 0, 0, "2026-07-10", 7, 0, 3),
    ];
    expect(sleepMinutesForMorning(samples, "2026-07-10")).toBe(480);
  });

  it("ignores sleep outside the 18:00→18:00 window and returns null when none", () => {
    const samples = [sleep("2026-07-08", 23, 0, "2026-07-09", 6, 0, 1)];
    expect(sleepMinutesForMorning(samples, "2026-07-10")).toBeNull();
    // A nap ending after 18:00 is clipped.
    const nap = [sleep("2026-07-10", 17, 0, "2026-07-10", 19, 0, 1)];
    expect(sleepMinutesForMorning(nap, "2026-07-10")).toBe(60);
  });
});

describe("vitals import", () => {
  it("takes the latest weight and BP per day and builds import items", () => {
    const weights = [
      { startDate: at("2026-07-10", 7), endDate: at("2026-07-10", 7), quantity: 80.44 },
      { startDate: at("2026-07-10", 21), endDate: at("2026-07-10", 21), quantity: 81.06 },
    ];
    expect(latestPerDay(weights).get("2026-07-10")?.quantity).toBe(81.06);
    const bp = [{ startDate: at("2026-07-11", 8), endDate: at("2026-07-11", 8), systolic: 118.4, diastolic: 76.6 }];
    const items = buildVitalsImport(["2026-07-10", "2026-07-11", "2026-07-12"], weights, bp, []);
    expect(items).toEqual([
      { entry_date: "2026-07-10", weight_kg: 81.1 },
      { entry_date: "2026-07-11", systolic: 118, diastolic: 77 },
    ]);
  });

  it("syncs 14 days first, then from the day before the last sync", () => {
    const first = syncDates(null, "2026-07-14");
    expect(first).toHaveLength(14);
    expect(first[0]).toBe("2026-07-01");
    expect(syncDates("2026-07-12", "2026-07-14")).toEqual(["2026-07-11", "2026-07-12", "2026-07-13", "2026-07-14"]);
  });
});

const workout = (over: Partial<PlainWorkout> = {}): PlainWorkout => ({
  uuid: "w1",
  activityType: HK_ACTIVITY.running,
  startDate: at("2026-07-10", 7),
  endDate: at("2026-07-10", 7, 40),
  durationSeconds: 2400,
  sourceBundleId: "com.apple.health",
  sourceName: "Apple Watch",
  ...over,
});

describe("workouts", () => {
  it("maps session types to workout types", () => {
    expect(workoutActivityFor("run")).toBe(HK_ACTIVITY.running);
    expect(workoutActivityFor("strength")).toBe(HK_ACTIVITY.functionalStrengthTraining);
    expect(workoutActivityFor("mobility")).toBe(HK_ACTIVITY.flexibility);
    expect(workoutActivityFor("rest")).toBeNull();
  });

  it("filters out this app's own workouts", () => {
    const ws = [workout(), workout({ uuid: "mine", sourceBundleId: "com.ascii27.cadence" })];
    expect(externalWorkouts(ws, "com.ascii27.cadence").map((w) => w.uuid)).toEqual(["w1"]);
  });

  it("places past-day workouts at noon and today's ending now", () => {
    const now = at("2026-07-10", 18, 30);
    const today = workoutWindow("2026-07-10", 30, now);
    expect(today.end).toEqual(now);
    expect(today.start).toEqual(at("2026-07-10", 18, 0));
    const past = workoutWindow("2026-07-08", 45, now);
    expect(past.end).toEqual(at("2026-07-08", 12));
    expect(past.start).toEqual(at("2026-07-08", 11, 15));
  });
});

describe("decideSessionWrite (sessions out)", () => {
  const log = { status: "completed" as const, session_type: "run" as const, duration_minutes: 35, source: "manual", healthkit_workout_id: null };

  it("writes a completed, unlinked session", () => {
    expect(decideSessionWrite(log, null, 0)).toEqual({ action: "write", activityType: HK_ACTIVITY.running });
    expect(decideSessionWrite({ ...log, status: "partial" }, null, 0).action).toBe("write");
  });

  it("doesn't duplicate a workout another app already recorded that day", () => {
    expect(decideSessionWrite(log, null, 1).action).toBe("none");
  });

  it("never writes logs linked to an imported Health workout", () => {
    expect(decideSessionWrite({ ...log, source: "healthkit", healthkit_workout_id: "hk" }, null, 0).action).toBe("none");
  });

  it("skips missed, rest and zero-length sessions", () => {
    expect(decideSessionWrite({ ...log, status: "missed" }, null, 0).action).toBe("none");
    expect(decideSessionWrite({ ...log, session_type: "rest" }, null, 0).action).toBe("none");
    expect(decideSessionWrite({ ...log, duration_minutes: 0 }, null, 0).action).toBe("none");
  });

  it("rewrites its own workout when duration or status changes, else leaves it", () => {
    const written = { ...log, healthkit_workout_id: "mine" };
    expect(decideSessionWrite(written, { status: "completed", duration_minutes: 35 }, 0).action).toBe("none");
    expect(decideSessionWrite({ ...written, duration_minutes: 50 }, { status: "completed", duration_minutes: 35 }, 0)).toEqual({
      action: "rewrite",
      activityType: HK_ACTIVITY.running,
      deleteUuid: "mine",
    });
    expect(decideSessionWrite({ ...written, status: "missed" }, { status: "completed", duration_minutes: 35 }, 0)).toEqual({
      action: "delete",
      deleteUuid: "mine",
    });
  });
});
