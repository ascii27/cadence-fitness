import AsyncStorage from "@react-native-async-storage/async-storage";

import * as queue from "@/lib/offlineQueue";

const log = (d: string) => ({ status: "completed" as const, duration_minutes: 30, session_date: d });

beforeEach(async () => {
  await AsyncStorage.clear();
});

describe("offline queue", () => {
  it("persists items in order", async () => {
    await queue.enqueue({ kind: "create", payload: log("2026-07-01") });
    await queue.enqueue({ kind: "vitals", date: "2026-07-01", payload: { weight_kg: 80 } });
    await queue.enqueue({ kind: "create", payload: log("2026-07-02") });
    const items = await queue.list();
    expect(items.map((i) => i.kind)).toEqual(["create", "vitals", "create"]);
    expect(await queue.count()).toBe(3);
  });

  it("concurrent enqueues don't drop items", async () => {
    await Promise.all(Array.from({ length: 10 }, (_, i) => queue.enqueue({ kind: "create", payload: log(`2026-07-${10 + i}`) })));
    expect(await queue.count()).toBe(10);
  });

  it("flush sends in order and stops at the first failure", async () => {
    await queue.enqueue({ kind: "create", payload: log("2026-07-01") });
    await queue.enqueue({ kind: "create", payload: log("2026-07-02") });
    await queue.enqueue({ kind: "create", payload: log("2026-07-03") });
    const sent: string[] = [];
    const res = await queue.flush(async (item) => {
      const d = ((item as { payload: { session_date: string } }).payload).session_date;
      if (d === "2026-07-02") throw new Error("offline");
      sent.push(d);
    });
    expect(sent).toEqual(["2026-07-01"]);
    expect(res).toEqual({ sent: 1, remaining: 2 });

    const res2 = await queue.flush(async () => undefined);
    expect(res2).toEqual({ sent: 2, remaining: 0 });
  });

  it("clear empties the queue (sign-out)", async () => {
    await queue.enqueue({ kind: "create", payload: log("2026-07-01") });
    await queue.clear();
    expect(await queue.count()).toBe(0);
  });
});
