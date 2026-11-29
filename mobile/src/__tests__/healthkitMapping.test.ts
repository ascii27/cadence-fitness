import {
  buildActivityImport,
  buildMetricsImport,
  mindfulMinutesPerDay,
  roundMetric,
  sleepStagesForMorning,
  buildVitalsImport,
  standHoursPerDay,
  suggestableWorkouts,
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

describe("activity in", () => {
  const w = (uuid: string, day: string, h: number, mins: number): PlainWorkout => ({
    uuid,
    activityType: HK_ACTIVITY.running,
    startDate: at(day, h),
    endDate: at(day, h, mins),
    durationSeconds: mins * 60,
    sourceBundleId: "com.strava",
    sourceName: "Strava",
  });

  it("counts distinct stood hours per day", () => {
    const m = standHoursPerDay([
      { startDate: at("2026-07-10", 9), value: 0 },
      { startDate: at("2026-07-10", 9, 30), value: 0 }, // same hour (Watch + duplicate)
      { startDate: at("2026-07-10", 10), value: 1 }, // idle
      { startDate: at("2026-07-10", 11), value: 0 },
    ]);
    expect(m.get("2026-07-10")).toBe(2);
  });

  it("builds one item per date with rounded totals and that day's workouts", () => {
    const items = buildActivityImport(["2026-07-09", "2026-07-10"], {
      steps: [{ date: "2026-07-10", value: 8432.7 }],
      distanceM: [{ date: "2026-07-10", value: 6120.2 }],
      exerciseMinutes: [{ date: "2026-07-10", value: 41 }],
      activeEnergyKcal: [{ date: "2026-07-10", value: 512.4 }],
      stand: [{ startDate: at("2026-07-10", 8), value: 0 }],
      workouts: [w("A", "2026-07-10", 7, 35)],
    });
    expect(items[0]).toEqual({
      activity_date: "2026-07-09",
      steps: null,
      distance_m: null,
      exercise_minutes: null,
      active_energy_kcal: null,
      stand_hours: null,
      workouts: [],
    });
    expect(items[1]).toMatchObject({ steps: 8433, distance_m: 6120, exercise_minutes: 41, active_energy_kcal: 512, stand_hours: 1 });
    expect(items[1].workouts).toEqual([
      expect.objectContaining({ uuid: "A", name: "Running", duration_minutes: 35, source_name: "Strava", energy_kcal: null }),
    ]);
  });

  it("suggests unlinked workouts, longest first", () => {
    const ws = [
      { uuid: "short", duration_minutes: 12 },
      { uuid: "linked", duration_minutes: 50 },
      { uuid: "long", duration_minutes: 40 },
    ];
    expect(suggestableWorkouts(ws, "linked").map((x) => x.uuid)).toEqual(["long", "short"]);
  });
});

describe("health metrics in", () => {
  it("splits a night into stages, overlaps counted once", () => {
    const stages = sleepStagesForMorning(
      [
        sleep("2026-07-09", 22, 30, "2026-07-10", 6, 30, 0), // in bed 480
        sleep("2026-07-09", 23, 0, "2026-07-10", 1, 0, 3), // core 120
        sleep("2026-07-10", 0, 30, "2026-07-10", 1, 0, 3), // overlapping core (Watch + phone)
        sleep("2026-07-10", 1, 0, "2026-07-10", 2, 0, 4), // deep 60
        sleep("2026-07-10", 2, 0, "2026-07-10", 2, 30, 5), // REM 30
        sleep("2026-07-10", 2, 30, "2026-07-10", 2, 40, 2), // awake 10
      ],
      "2026-07-10",
    );
    expect(stages).toEqual({
      sleep_in_bed_minutes: 480,
      sleep_asleep_minutes: 210,
      sleep_core_minutes: 120,
      sleep_deep_minutes: 60,
      sleep_rem_minutes: 30,
      sleep_awake_minutes: 10,
    });
  });

  it("sums mindful minutes per day", () => {
    const m = mindfulMinutesPerDay([
      { startDate: at("2026-07-10", 7), endDate: at("2026-07-10", 7, 10) },
      { startDate: at("2026-07-10", 21), endDate: at("2026-07-10", 21, 5) },
    ]);
    expect(m.get("2026-07-10")).toBe(15);
  });

  it("rounds without float noise", () => {
    expect(roundMetric(0.1 + 0.2)).toBe(0.3);
    expect(roundMetric(44.1234)).toBe(44.12);
    expect(roundMetric(8432.7)).toBe(8433);
  });

  it("builds per-day readings: scaled values, nulls for covered keys with no data", () => {
    const days = buildMetricsImport(["2026-07-09", "2026-07-10"], [
      { keys: ["body_fat_pct"], unit: "%", scale: 100, rows: [{ date: "2026-07-10", key: "body_fat_pct", value: 0.183 }] },
      { keys: ["heart_rate_bpm_avg", "heart_rate_bpm_min"], unit: "bpm", rows: [{ date: "2026-07-10", key: "heart_rate_bpm_avg", value: 71.26 }] },
    ]);
    expect(days[0].metrics).toEqual({ body_fat_pct: null, heart_rate_bpm_avg: null, heart_rate_bpm_min: null });
    expect(days[1].metrics).toEqual({
      body_fat_pct: { value: 18.3, unit: "%" },
      heart_rate_bpm_avg: { value: 71.26, unit: "bpm" },
      heart_rate_bpm_min: null,
    });
  });
});
