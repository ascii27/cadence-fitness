import AsyncStorage from "@react-native-async-storage/async-storage";

import { api } from "@/lib/api";
import * as native from "@/lib/healthkit/native";
import { clearHealthState, connect, mirrorSessionToHealth, syncVitals } from "@/lib/healthkit/sync";
import type { SessionLog } from "@/lib/types";

jest.mock("@/lib/healthkit/native", () => ({
  available: jest.fn(() => true),
  requestPermissions: jest.fn(async () => true),
  bodyMassKg: jest.fn(async () => []),
  bloodPressure: jest.fn(async () => []),
  sleep: jest.fn(async () => []),
  workouts: jest.fn(async () => []),
  workoutMetrics: jest.fn(),
  saveWorkout: jest.fn(async () => "NEW-UUID"),
  deleteWorkout: jest.fn(async () => undefined),
}));
jest.mock("@/lib/api", () => ({
  api: { post: jest.fn(async () => ({ updated: [], entries: [] })), patch: jest.fn(async () => ({})) },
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

describe("vitals sync", () => {
  it("imports days with data and is debounced", async () => {
    n.bodyMassKg.mockResolvedValueOnce([{ startDate: new Date(), endDate: new Date(), quantity: 80 }]);
    await syncVitals({ force: true });
    expect(a.post).toHaveBeenCalledWith("/api/vitals/import", { entries: [expect.objectContaining({ weight_kg: 80 })] });
    a.post.mockClear();
    await expect(syncVitals()).resolves.toEqual({ skipped: "debounced", updated: [] });
    expect(a.post).not.toHaveBeenCalled();
  });

  it("skips entirely when not connected", async () => {
    await clearHealthState();
    await expect(syncVitals({ force: true })).resolves.toEqual({ skipped: "not_connected", updated: [] });
  });
});
