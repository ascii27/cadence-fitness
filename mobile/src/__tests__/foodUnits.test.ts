import { amountUnit, formatAmount, fromDisplayAmount, G_PER_OZ, ML_PER_FLOZ, toDisplayAmount } from "@/lib/food/units";

describe("food units", () => {
  it("metric is stored as-is", () => {
    expect(toDisplayAmount(150, "mass", "metric")).toBe(150);
    expect(fromDisplayAmount(150, "mass", "metric")).toBe(150);
    expect(formatAmount(250, "volume", "metric")).toBe("250 ml");
  });

  it("converts grams and ounces both ways", () => {
    expect(toDisplayAmount(100, "mass", "imperial")).toBe(3.5);
    expect(fromDisplayAmount(1, "mass", "imperial")).toBeCloseTo(G_PER_OZ, 1);
    expect(fromDisplayAmount(toDisplayAmount(340, "mass", "imperial"), "mass", "imperial")).toBeCloseTo(340, -1);
    expect(formatAmount(28.35, "mass", "imperial")).toBe("1 oz");
  });

  it("converts millilitres and fluid ounces both ways", () => {
    expect(toDisplayAmount(355, "volume", "imperial")).toBe(12);
    expect(fromDisplayAmount(8, "volume", "imperial")).toBeCloseTo(8 * ML_PER_FLOZ, 1);
    expect(amountUnit("volume", "imperial")).toBe("fl oz");
  });

  it("never converts counted foods", () => {
    for (const units of ["metric", "imperial"] as const) {
      expect(toDisplayAmount(2, "count", units)).toBe(2);
      expect(fromDisplayAmount(3, "count", units)).toBe(3);
      expect(amountUnit("count", units)).toBeNull();
      expect(formatAmount(2, "count", units)).toBe("2 ×");
    }
  });
});
