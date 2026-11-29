import type { Equipment, OnboardingInput } from "./types";

export const GOAL_OPTIONS: { key: string; label: string }[] = [
  { key: "general_fitness", label: "General fitness" },
  { key: "fat_loss", label: "Fat loss" },
  { key: "upper_body_strength", label: "Upper-body strength" },
  { key: "lower_body_strength", label: "Lower-body strength" },
  { key: "endurance", label: "Endurance" },
  { key: "marathon_build", label: "Marathon build" },
  { key: "mobility", label: "Mobility" },
  { key: "joint_longevity", label: "Joint longevity" },
];

export const EQUIPMENT_OPTIONS: { key: Equipment; label: string }[] = [
  { key: "none", label: "None" },
  { key: "dumbbells", label: "Dumbbells" },
  { key: "gym", label: "Gym" },
];

export const PROTECT_OPTIONS = ["knees", "hips", "lower_back", "shoulders", "wrists", "ankles", "neck"];

export const MAX_GOALS = 3;

export function toggleGoal(goals: string[], key: string): string[] {
  if (goals.includes(key)) return goals.filter((g) => g !== key);
  if (goals.length >= MAX_GOALS) return goals;
  return [...goals, key];
}

export const STEPS = ["name", "units", "goals", "constraints", "health"] as const;
export type Step = (typeof STEPS)[number];

/** Why the current step can't advance (null = OK). */
export function stepError(step: Step, draft: OnboardingInput): string | null {
  switch (step) {
    case "name":
      return draft.display_name.trim() ? null : "Tell us what to call you.";
    case "goals":
      return draft.goals.length >= 1 && draft.goals.length <= MAX_GOALS ? null : "Pick 1–3 goals.";
    case "constraints": {
      const c = draft.constraints;
      if (c.days_per_week < 1 || c.days_per_week > 7) return "Days per week must be 1–7.";
      if (c.minutes_per_session < 5 || c.minutes_per_session > 240) return "Minutes must be 5–240.";
      return null;
    }
    default:
      return null;
  }
}

export function emptyDraft(name: string | null, timezone: string | null): OnboardingInput {
  return {
    display_name: name ?? "",
    units_weight: "kg",
    units_distance: "km",
    timezone,
    goals: [],
    constraints: { days_per_week: 4, minutes_per_session: 30, equipment: "none", protect: [] },
  };
}
