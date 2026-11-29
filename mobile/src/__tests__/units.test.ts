import { displayToKg, displayToKm, formatWeight, kgToDisplay, kmToDisplay } from "@/lib/units";

describe("units", () => {
  it("converts weight both ways", () => {
    expect(kgToDisplay(80, "kg")).toBe(80);
    expect(kgToDisplay(80, "lb")).toBe(176.4);
    expect(displayToKg(176.4, "lb")).toBe(80.01);
    expect(displayToKg(80.04, "kg")).toBe(80.04);
  });

  it("round-trips a typed lb value to the same display value", () => {
    for (const lb of [150, 176.4, 201.2]) expect(kgToDisplay(displayToKg(lb, "lb"), "lb")).toBe(lb);
  });

  it("converts distance", () => {
    expect(kmToDisplay(10, "mi")).toBe(6.21);
    expect(displayToKm(26.2, "mi")).toBe(42.165);
    expect(kmToDisplay(5, "km")).toBe(5);
  });

  it("formats weight", () => {
    expect(formatWeight(null, "kg")).toBeNull();
    expect(formatWeight(80, "lb")).toBe("176.4 lb");
  });
});
