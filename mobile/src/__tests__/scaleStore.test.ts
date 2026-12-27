import AsyncStorage from "@react-native-async-storage/async-storage";

import * as native from "@/lib/healthkit/native";
import { syncHealthNow } from "@/lib/healthkit/sync";
import type { ScaleReading } from "@/lib/scale/protocol";
import { answerPending, clearScaleState, handleReading, loadScale, pairScale, retryUnsaved } from "@/lib/scale/store";

jest.mock("@/lib/healthkit/native", () => ({ saveBodyMeasurements: jest.fn(async () => undefined) }));
jest.mock("@/lib/healthkit/sync", () => ({ syncHealthNow: jest.fn(async () => ({ errors: [] })) }));

const save = native.saveBodyMeasurements as jest.Mock;
const sync = syncHealthNow as jest.Mock;
const NOW = 1_800_000_000_000;
const reading = (over: Partial<ScaleReading> = {}): ScaleReading => ({
  id: "A1",
  weightKg: 80,
  bodyFatPct: 25,
  userId: "1",
  userName: "Mike",
  at: NOW,
  ...over,
});

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  await clearScaleState();
  await pairScale({ id: "P1", name: "QardioBase2" });
});

/** Weigh in once and confirm it's me, so later readings are recognised. */
async function claim() {
  await handleReading(reading({ id: "FIRST" }), NOW);
  await answerPending((await loadScale()).pending[0].key, true);
  jest.clearAllMocks();
}

describe("first weigh-in", () => {
  it("asks before saving anything", async () => {
    await handleReading(reading(), NOW);
    expect(save).not.toHaveBeenCalled();
    expect((await loadScale()).pending).toHaveLength(1);
  });

  it("on yes, saves it, syncs, and remembers the scale user", async () => {
    await handleReading(reading(), NOW);
    await answerPending((await loadScale()).pending[0].key, true);
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ weightKg: 80, bodyFatPct: 25, leanMassKg: 60, at: new Date(NOW) }));
    expect(sync).toHaveBeenCalledTimes(1);
    expect(await loadScale()).toMatchObject({ owner: { userId: "1", userName: "Mike" }, pending: [] });
  });

  it("on no, saves nothing, learns nothing, and doesn't ask about it again", async () => {
    await handleReading(reading(), NOW);
    await answerPending((await loadScale()).pending[0].key, false);
    await handleReading(reading(), NOW);
    expect(save).not.toHaveBeenCalled();
    expect(await loadScale()).toMatchObject({ owner: null, pending: [] });
  });
});

describe("once it knows me", () => {
  beforeEach(claim);

  it("saves my weigh-ins without asking", async () => {
    await handleReading(reading({ id: "A2", weightKg: 79.5 }), NOW);
    expect(save).toHaveBeenCalledTimes(1);
    expect((await loadScale()).last).toMatchObject({ weightKg: 79.5, outcome: "saved" });
  });

  it("never saves someone else's", async () => {
    await handleReading(reading({ id: "A2", userId: "2" }), NOW);
    expect(save).not.toHaveBeenCalled();
    expect(await loadScale()).toMatchObject({ pending: [], last: { outcome: "ignored" } });
  });

  it("asks about a guest weigh-in, and yes doesn't change who I am", async () => {
    await handleReading(reading({ id: "A2", userId: null, userName: null }), NOW);
    expect(save).not.toHaveBeenCalled();
    await answerPending((await loadScale()).pending[0].key, true);
    expect(save).toHaveBeenCalledTimes(1);
    expect((await loadScale()).owner?.userId).toBe("1");
  });

  it("saves the same weigh-in once, including when both reads arrive together", async () => {
    await Promise.all([handleReading(reading({ id: "A2" }), NOW), handleReading(reading({ id: "A2" }), NOW)]);
    await handleReading(reading({ id: "A2" }), NOW + 60_000);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("adds only the body fat when it arrives on a repeat", async () => {
    await handleReading(reading({ id: "A2", bodyFatPct: null }), NOW);
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ weightKg: 80, bodyFatPct: null, leanMassKg: null }));
    const { key } = save.mock.calls[0][0];
    await handleReading(reading({ id: "A2" }), NOW + 5_000);
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ key, weightKg: null, bodyFatPct: 25, leanMassKg: 60 }));
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("keeps a weigh-in Apple Health refused, and can retry it", async () => {
    save.mockRejectedValueOnce(new Error("Not authorized"));
    await handleReading(reading({ id: "A2" }), NOW);
    expect(await loadScale()).toMatchObject({ unsaved: [{ weightKg: 80 }], error: expect.stringContaining("Not authorized") });
    expect(sync).not.toHaveBeenCalled();
    await retryUnsaved();
    expect(await loadScale()).toMatchObject({ unsaved: [], error: null });
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("still counts as saved when the sync to Cadence fails", async () => {
    sync.mockRejectedValueOnce(new Error("offline"));
    await handleReading(reading({ id: "A2" }), NOW);
    expect(await loadScale()).toMatchObject({ unsaved: [], last: { outcome: "saved" } });
  });
});

it("adds late body fat to a weigh-in still waiting for an answer", async () => {
  await handleReading(reading({ bodyFatPct: null }), NOW);
  await handleReading(reading(), NOW + 5_000);
  const { pending } = await loadScale();
  expect(pending).toMatchObject([{ bodyFatPct: 25 }]);
});

it("forgets everything on sign-out", async () => {
  await claim();
  await clearScaleState();
  expect(await loadScale()).toMatchObject({ device: null, owner: null, pending: [], last: null });
});

it("ignores a reading that lands after the scale was forgotten", async () => {
  await clearScaleState();
  await handleReading(reading(), NOW);
  expect((await loadScale()).pending).toEqual([]);
});
