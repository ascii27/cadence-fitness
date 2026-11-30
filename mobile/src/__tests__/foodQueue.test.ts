import AsyncStorage from "@react-native-async-storage/async-storage";
import { QueryClient } from "@tanstack/react-query";

import { ApiError, NetworkError } from "@/lib/api";
import { dayKey, logEntries, sendQueuedFood } from "@/lib/food/queries";
import { quickAddEntry } from "@/lib/food/nutrition";
import type { FoodDay } from "@/lib/food/types";
import * as queue from "@/lib/offlineQueue";
import { sendQueued } from "@/lib/queries";
import { mirrorFoodToHealth, removeFoodFromHealth } from "@/lib/healthkit/sync";

jest.mock("@/lib/healthkit/sync", () => ({
  mirrorSessionToHealth: jest.fn(),
  mirrorFoodToHealth: jest.fn(async () => undefined),
  removeFoodFromHealth: jest.fn(async () => undefined),
}));
jest.mock("@/lib/api", () => {
  const actual = jest.requireActual("@/lib/api");
  return { ...actual, api: { get: jest.fn(), post: jest.fn(), patch: jest.fn(), put: jest.fn(), delete: jest.fn(), upload: jest.fn() } };
});
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { api } = require("@/lib/api") as { api: Record<string, jest.Mock> };

const zero = { calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0, sugar_g: 0, fiber_g: 0, sodium_mg: 0 };
const emptyDay = (date: string): FoodDay => ({
  date, entries: [], totals: zero, meals: { breakfast: zero, lunch: zero, dinner: zero, snack: zero },
  goal: null, workout_kcal: 0, workout_adjustment_kcal: 0, target_calories: 1800, remaining_calories: 1800,
});

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
});

describe("food writes offline", () => {
  it("queues entries that can't reach the server and shows them right away", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
    const date = "2026-11-30";
    qc.setQueryData(dayKey(date), emptyDay(date));
    api.post.mockRejectedValue(new NetworkError("offline"));
    const a = quickAddEntry({ calories: 300 }, "lunch", date);
    const b = quickAddEntry({ calories: 200 }, "lunch", date);

    expect(await logEntries(qc, [a, b])).toEqual({ saved: 0, queued: 2 });
    expect(api.post).toHaveBeenCalledTimes(1); // stops trying once offline
    const items = await queue.list();
    expect(items.map((i) => i.kind)).toEqual(["food_create", "food_create"]);
    const day = qc.getQueryData<FoodDay>(dayKey(date))!;
    expect(day.entries.map((e) => e.pending)).toEqual([true, true]);
    expect(day.totals.calories).toBe(500);
    expect(day.meals.lunch.calories).toBe(500);
    expect(day.remaining_calories).toBe(1300);

    // Back online: the queue replays with the same client ids.
    api.post.mockResolvedValue({});
    const res = await queue.flush(sendQueued);
    expect(res).toEqual({ sent: 2, remaining: 0 });
    expect(api.post.mock.calls.slice(1).map((c) => c[1].id)).toEqual([a.id, b.id]);
  });

  it("non-network errors are not queued", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
    api.post.mockRejectedValue(new ApiError(422, "bad"));
    await expect(logEntries(qc, [quickAddEntry({ calories: 1 }, "snack", "2026-11-30")])).rejects.toThrow("bad");
    expect(await queue.count()).toBe(0);
  });

  it("replaying a patch or delete of an entry that's gone doesn't block the queue", async () => {
    api.patch.mockRejectedValue(new ApiError(404, "Entry not found"));
    api.delete.mockRejectedValue(new ApiError(404, "Entry not found"));
    await queue.enqueue({ kind: "food_patch", entry_id: "fe_gone12345", payload: { calories: 1 } });
    await queue.enqueue({ kind: "food_delete", entry_id: "fe_gone12345" });
    expect(await queue.flush(sendQueued)).toEqual({ sent: 2, remaining: 0 });
  });

  it("a network failure keeps the item queued", async () => {
    api.delete.mockRejectedValue(new NetworkError("offline"));
    await expect(sendQueuedFood({ client_id: "c", created_at: 0, seq: 0, kind: "food_delete", entry_id: "fe_x1234567" })).rejects.toThrow();
  });
});

describe("Apple Health write-back (ASC-86)", () => {
  it("offline-queued entries write to Health after they sync, with the server's copy", async () => {
    const e = quickAddEntry({ calories: 300 }, "lunch", "2026-11-30");
    const saved = { ...e, updated_at: "2026-11-30T03:00:00Z", deleted_at: null };
    api.post.mockResolvedValue(saved);
    api.patch.mockResolvedValue({ ...saved, calories: 350 });
    api.delete.mockResolvedValue({ ok: true });
    await queue.enqueue({ kind: "food_create", payload: e });
    await queue.enqueue({ kind: "food_patch", entry_id: e.id, payload: { calories: 350 } });
    await queue.enqueue({ kind: "food_delete", entry_id: e.id });
    expect(await queue.flush(sendQueued)).toEqual({ sent: 3, remaining: 0 });
    expect(mirrorFoodToHealth).toHaveBeenNthCalledWith(1, saved);
    expect(mirrorFoodToHealth).toHaveBeenNthCalledWith(2, expect.objectContaining({ calories: 350 }));
    expect(removeFoodFromHealth).toHaveBeenCalledWith(e.id);
  });

  it("nothing is written to Health while the entry is still queued", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
    api.post.mockRejectedValue(new NetworkError("offline"));
    await logEntries(qc, [quickAddEntry({ calories: 300 }, "lunch", "2026-11-30")]);
    expect(mirrorFoodToHealth).not.toHaveBeenCalled();
  });

  it("an online save mirrors the saved entry", async () => {
    const qc = new QueryClient();
    const e = quickAddEntry({ calories: 300 }, "lunch", "2026-11-30");
    api.post.mockResolvedValue({ ...e, updated_at: "x" });
    await logEntries(qc, [e]);
    expect(mirrorFoodToHealth).toHaveBeenCalledWith(expect.objectContaining({ id: e.id }));
  });
});
