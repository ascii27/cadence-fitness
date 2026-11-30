import AsyncStorage from "@react-native-async-storage/async-storage";

import { api } from "@/lib/api";
import * as native from "@/lib/healthkit/native";
import { clearHealthState, connect, lastSyncError, mirrorSessionToHealth, syncHealth } from "@/lib/healthkit/sync";
import type { SessionLog } from "@/lib/types";

jest.mock("@/lib/healthkit/native", () => ({
  available: jest.fn(() => true),
  requestPermissions: jest.fn(async () => true),
  bodyMassKg: jest.fn(async () => []),
  bloodPressure: jest.fn(async () => []),
  sleep: jest.fn(async () => []),
  workouts: jest.fn(async () => []),
  dailyStatistics: jest.fn(async () => []),
  mindfulSessions: jest.fn(async () => []),
  standHours: jest.fn(async () => []),
  iosMajor: jest.fn(() => 18),
  PERMISSIONS_VERSION: 3,
  workoutMetrics: jest.fn(),
  saveWorkout: jest.fn(async () => "NEW-UUID"),
  deleteWorkout: jest.fn(async () => undefined),
}));
jest.mock("@/lib/api", () => ({
  api: { post: jest.fn(async () => ({ updated: [], entries: [] })), patch: jest.fn(async () => ({})) },
}));
jest.mock("@/lib/config", () => ({ BUNDLE_ID: "com.ascii27.cadence" }));
jest.mock("@/lib/format", () => ({
  ...jest.requireActual("@/lib/format"),
  todayISO: () => "2026-07-10",
}));

const n = native as jest.Mocked<typeof native>;
const a = api as jest.Mocked<typeof api>;

const log = (over: Partial<SessionLog> = {}): SessionLog =>
  ({
    log_id: "L1",
    session_date: "2026-07-10",
    session_type: "run",
    status: "completed",
    duration_minutes: 30,
    source: "manual",
    healthkit_workout_id: null,
    health_metrics: {},
    ...over,
  }) as SessionLog;

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  await connect();
});

describe("sessions out", () => {
  it("writes the workout and records its UUID on the log", async () => {
    await expect(mirrorSessionToHealth(log(), null)).resolves.toBe("NEW-UUID");
    expect(n.saveWorkout).toHaveBeenCalledWith(37, expect.any(Date), expect.any(Date), "L1");
    expect(a.patch).toHaveBeenCalledWith("/api/sessions/L1", { healthkit_workout_id: "NEW-UUID" });
  });

  it("skips when another app has a workout that day", async () => {
    n.workouts.mockResolvedValueOnce([
      { uuid: "W", activityType: 37, startDate: new Date(2026, 6, 10, 7), endDate: new Date(2026, 6, 10, 8), durationSeconds: 3600, sourceBundleId: "com.strava", sourceName: "Strava" },
    ]);
    await mirrorSessionToHealth(log(), null);
    expect(n.saveWorkout).not.toHaveBeenCalled();
    expect(a.patch).not.toHaveBeenCalled();
  });

  it("ignores its own earlier workouts when checking for duplicates", async () => {
    n.workouts.mockResolvedValueOnce([
      { uuid: "MINE", activityType: 37, startDate: new Date(2026, 6, 10, 7), endDate: new Date(2026, 6, 10, 8), durationSeconds: 3600, sourceBundleId: "com.ascii27.cadence", sourceName: "Cadence" },
    ]);
    await mirrorSessionToHealth(log(), null);
    expect(n.saveWorkout).toHaveBeenCalled();
  });

  it("deletes and rewrites on a duration change", async () => {
    await mirrorSessionToHealth(log({ healthkit_workout_id: "OLD", duration_minutes: 45 }), { status: "completed", duration_minutes: 30 });
    expect(n.deleteWorkout).toHaveBeenCalledWith("OLD");
    expect(n.saveWorkout).toHaveBeenCalled();
  });

  it("does nothing when Health isn't connected", async () => {
    await clearHealthState();
    await expect(mirrorSessionToHealth(log(), null)).resolves.toBeNull();
    expect(n.saveWorkout).not.toHaveBeenCalled();
  });
});

describe("health sync", () => {
  const empty = { updated: [], activityUpdated: [], metricsUpdated: [], foodUpdated: [], errors: [] };

  it("imports vitals days with data and is debounced", async () => {
    n.bodyMassKg.mockResolvedValueOnce([{ startDate: new Date(2026, 6, 10, 7), endDate: new Date(2026, 6, 10, 7), quantity: 80 }]);
    await syncHealth({ force: true });
    expect(a.post).toHaveBeenCalledWith("/api/vitals/import", { entries: [expect.objectContaining({ weight_kg: 80 })] });
    a.post.mockClear();
    await expect(syncHealth()).resolves.toEqual({ skipped: "debounced", ...empty });
    expect(a.post).not.toHaveBeenCalled();
  });

  it("skips entirely when not connected", async () => {
    await clearHealthState();
    await expect(syncHealth({ force: true })).resolves.toEqual({ skipped: "not_connected", ...empty });
  });

  it("imports daily activity with only other apps' workouts", async () => {
    n.dailyStatistics.mockImplementation(async (m) =>
      m.id === "HKQuantityTypeIdentifierStepCount" ? [{ date: "2026-07-10", key: "steps", value: 11234.4 }] : [],
    );
    n.workouts.mockResolvedValueOnce([
      { uuid: "S", activityType: 37, startDate: new Date(2026, 6, 10, 7), endDate: new Date(2026, 6, 10, 7, 40), durationSeconds: 2400, sourceBundleId: "com.strava", sourceName: "Strava", energyKcal: 351.6 },
      { uuid: "MINE", activityType: 37, startDate: new Date(2026, 6, 10, 9), endDate: new Date(2026, 6, 10, 9, 30), durationSeconds: 1800, sourceBundleId: "com.ascii27.cadence", sourceName: "Cadence" },
    ]);
    a.post.mockResolvedValue({ updated: ["2026-07-10"], entries: [] });
    const res = await syncHealth({ force: true });
    expect(res.activityUpdated).toEqual(["2026-07-10"]);
    const call = a.post.mock.calls.find(([url]) => url === "/api/activity/import")!;
    const days = (call[1] as { days: { activity_date: string; steps: number | null; workouts: { uuid: string; energy_kcal: number | null }[] }[] }).days;
    const today = days.find((d) => d.activity_date === "2026-07-10")!;
    expect(today.steps).toBe(11234);
    expect(today.workouts.map((w) => [w.uuid, w.energy_kcal])).toEqual([["S", 352]]);
    n.dailyStatistics.mockReset();
    n.dailyStatistics.mockResolvedValue([]);
    a.post.mockReset();
    a.post.mockResolvedValue({ updated: [], entries: [] });
  });

  it("sends every catalog reading, scaled, with nulls clearing empty ones", async () => {
    n.dailyStatistics.mockImplementation(async (m) => {
      if (m.id === "HKQuantityTypeIdentifierVO2Max") return [{ date: "2026-07-10", key: "vo2max", value: 44.123 }];
      if (m.id === "HKQuantityTypeIdentifierOxygenSaturation") return [{ date: "2026-07-10", key: "oxygen_saturation_pct", value: 0.97 }];
      if (m.id === "HKQuantityTypeIdentifierDietarySodium") return [{ date: "2026-07-10", key: "sodium_mg", value: 2.3 }];
      return [];
    });
    n.sleep.mockResolvedValueOnce([
      { startDate: new Date(2026, 6, 9, 23), endDate: new Date(2026, 6, 10, 1), value: 4 }, // deep 120
    ]);
    await syncHealth({ force: true });
    const call = a.post.mock.calls.find(([url]) => url === "/api/health-metrics/import")!;
    const days = (call[1] as { days: { metric_date: string; metrics: Record<string, unknown> }[] }).days;
    const today = days.find((d) => d.metric_date === "2026-07-10")!.metrics;
    expect(today.vo2max).toEqual({ value: 44.12, unit: "ml/(kg*min)" });
    expect(today.oxygen_saturation_pct).toEqual({ value: 97, unit: "%" });
    expect(today.sodium_mg).toEqual({ value: 2300, unit: "mg" });
    expect(today.sleep_deep_minutes).toEqual({ value: 120, unit: "min" });
    expect(today.resting_heart_rate_bpm).toBeNull();
    n.dailyStatistics.mockReset();
    n.dailyStatistics.mockResolvedValue([]);
  });

  it("reports unreadable types without blocking the sync window", async () => {
    n.dailyStatistics.mockImplementation(async (m) => {
      if (m.id === "HKQuantityTypeIdentifierVO2Max") throw new Error("boom");
      return [];
    });
    const res = await syncHealth({ force: true });
    expect(res.errors).toEqual(["Couldn't read 1 reading(s): Cardio fitness (VO₂ max) (boom)"]);
    // Readings that failed are left out (not cleared).
    const call = a.post.mock.calls.find(([url]) => url === "/api/health-metrics/import")!;
    const day = (call[1] as { days: { metrics: Record<string, unknown> }[] }).days[0];
    expect("vo2max" in day.metrics).toBe(false);
    await expect(syncHealth()).resolves.toMatchObject({ skipped: "debounced" });
    n.dailyStatistics.mockReset();
    n.dailyStatistics.mockResolvedValue([]);
  });

  it("records failures, keeps the other part going, and retries next time", async () => {
    n.standHours.mockRejectedValueOnce(new Error("Authorization not determined"));
    const res = await syncHealth({ force: true });
    expect(res.errors).toEqual(["Activity: Authorization not determined"]);
    expect(await lastSyncError()).toBe("Activity: Authorization not determined");
    // Not debounced after a failure: the next foreground tries again.
    const again = await syncHealth();
    expect(again.skipped).toBeUndefined();
    expect(again.errors).toEqual([]);
    expect(await lastSyncError()).toBeNull();
  });

  it("re-asks permissions once for users who connected before activity types existed", async () => {
    await AsyncStorage.removeItem("cadence.hk.permissions_version");
    n.requestPermissions.mockClear();
    await syncHealth({ force: true });
    await syncHealth({ force: true });
    expect(n.requestPermissions).toHaveBeenCalledTimes(1);
  });
});
