import { gate } from "@/lib/gate";
import { emptyDraft, stepError, toggleGoal } from "@/lib/onboarding";
import type { User } from "@/lib/types";

const user = (onboarded: boolean): User => ({
  user_id: "u",
  email: null,
  display_name: null,
  units_weight: "kg",
  units_distance: "km",
  timezone: null,
  onboarded,
  eva_coached: false,
});

describe("onboarding gating", () => {
  it("routes by auth status and onboarding flag", () => {
    expect(gate("loading", null)).toBe("loading");
    expect(gate("signedOut", null)).toBe("sign-in");
    expect(gate("signedIn", null)).toBe("sign-in");
    expect(gate("signedIn", user(false))).toBe("onboarding");
    expect(gate("signedIn", user(true))).toBe("app");
  });

  it("validates each step", () => {
    const d = emptyDraft(null, "Europe/London");
    expect(stepError("name", d)).not.toBeNull();
    expect(stepError("name", { ...d, display_name: "Ada" })).toBeNull();
    expect(stepError("goals", d)).not.toBeNull();
    expect(stepError("goals", { ...d, goals: ["fat_loss"] })).toBeNull();
    expect(stepError("constraints", d)).toBeNull();
    expect(stepError("constraints", { ...d, constraints: { ...d.constraints, days_per_week: 0 } })).not.toBeNull();
  });

  it("caps goals at three", () => {
    let g: string[] = [];
    for (const k of ["a", "b", "c", "d"]) g = toggleGoal(g, k);
    expect(g).toEqual(["a", "b", "c"]);
    expect(toggleGoal(g, "b")).toEqual(["a", "c"]);
  });
});
