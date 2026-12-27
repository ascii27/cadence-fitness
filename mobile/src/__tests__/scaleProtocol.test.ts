import {
  classify,
  decideOwner,
  isQardioBase,
  leanMassKg,
  parseResult,
  type HandledReading,
  type ScaleReading,
} from "@/lib/scale/protocol";

const NOW = new Date("2026-10-14T04:12:30Z").getTime();
const bytes = (s: string) => [...Buffer.from(s, "utf8")];
const result = (over: Record<string, unknown> = {}) => ({
  id: `00000000000004${Math.floor(NOW / 1000) - 20}`,
  weight: "87.4",
  bmi: "29.2",
  z: "474",
  fat: "26",
  user: "name",
  userid: "1000000001",
  ...over,
});
const parse = (over: Record<string, unknown> = {}) => parseResult(bytes(JSON.stringify(result(over))), NOW);
const reading = (over: Partial<ScaleReading> = {}): ScaleReading => ({
  id: "A1",
  weightKg: 87.4,
  bodyFatPct: 26,
  userId: "1",
  userName: "M",
  at: NOW,
  ...over,
});
const handled = (over: Partial<HandledReading> = {}): HandledReading => ({ ...reading(), key: "K", outcome: "saved", seenAt: NOW, ...over });

describe("finding the scale", () => {
  it("matches the scale's name in any case, but not Qardio's blood pressure cuff", () => {
    expect(isQardioBase("QardioBase2")).toBe(true);
    expect(isQardioBase("qardiobase")).toBe(true);
    expect(isQardioBase("QardioARM")).toBe(false);
    expect(isQardioBase(undefined)).toBe(false);
  });
});

describe("parsing a weigh-in", () => {
  it("reads weight, body fat, user and the scale's own time", () => {
    expect(parse()).toEqual({
      id: result().id,
      weightKg: 87.4,
      bodyFatPct: 26,
      userId: "1000000001",
      userName: "name",
      at: (Math.floor(NOW / 1000) - 20) * 1000,
    });
  });

  it("strips trailing NUL padding", () => {
    expect(parseResult([...bytes(JSON.stringify(result())), 0, 0, 0], NOW)?.weightKg).toBe(87.4);
  });

  it("keeps non-ASCII names", () => {
    expect(parse({ user: "Zoë" })?.userName).toBe("Zoë");
  });

  it("treats a missing or zero user as a guest", () => {
    expect(parse({ userid: undefined, user: undefined })).toMatchObject({ userId: null, userName: null });
    expect(parse({ userid: "0" })?.userId).toBeNull();
  });

  it("uses the phone's time when the scale's clock is missing or wrong", () => {
    expect(parse({ id: undefined })).toMatchObject({ id: null, at: NOW });
    expect(parse({ id: "000000000000040000000123" })?.at).toBe(NOW);
  });

  it.each(["0", "100", "1500"])("keeps only the weight when impedance is %s (socks on)", (z) => {
    expect(parse({ z })).toMatchObject({ weightKg: 87.4, bodyFatPct: null });
  });

  it.each([undefined, "", "0", "75"])("drops implausible body fat %s", (fat) => {
    expect(parse({ fat })).toMatchObject({ weightKg: 87.4, bodyFatPct: null });
  });

  it.each(["", "0", "19.9", "401", "abc", undefined])("rejects weight %s", (weight) => {
    expect(parse({ weight })).toBeNull();
  });

  it("rejects anything that isn't a JSON object", () => {
    for (const s of ["", "{", "null", "[]", "12"]) expect(parseResult(bytes(s), NOW)).toBeNull();
    expect(parseResult([0xff, 0xfe], NOW)).toBeNull();
  });

  it("works out lean mass from weight and body fat", () => {
    expect(leanMassKg(80, 25)).toBe(60);
  });
});

describe("spotting repeats", () => {
  it("treats a new id as a new weigh-in, even at the same weight", () => {
    expect(classify(reading({ id: "A2" }), [handled()], NOW)).toEqual({ kind: "new" });
  });

  it("recognises the same id however much later it is read", () => {
    expect(classify(reading(), [handled()], NOW + 86_400_000).kind).toBe("duplicate");
  });

  it("without an id, matches the same weight and user within 180 seconds", () => {
    const seen = [handled({ id: null })];
    expect(classify(reading({ id: null }), seen, NOW + 179_000).kind).toBe("duplicate");
    expect(classify(reading({ id: null }), seen, NOW + 181_000).kind).toBe("new");
    expect(classify(reading({ id: null, weightKg: 87.5 }), seen, NOW).kind).toBe("new");
    expect(classify(reading({ id: null, userId: "2" }), seen, NOW).kind).toBe("new");
  });

  it("reports body fat that arrives only on the repeat", () => {
    const seen = handled({ bodyFatPct: null });
    expect(classify(reading(), [seen], NOW)).toEqual({ kind: "adds_fat", previous: seen });
  });
});

describe("whose weigh-in it is", () => {
  it("saves mine, skips other people's, and asks when it can't tell", () => {
    const me = { userId: "1", userName: "M" };
    expect(decideOwner(reading(), me)).toBe("save");
    expect(decideOwner(reading({ userId: "2" }), me)).toBe("ignore");
    expect(decideOwner(reading({ userId: null }), me)).toBe("ask");
    expect(decideOwner(reading(), null)).toBe("ask");
  });
});
