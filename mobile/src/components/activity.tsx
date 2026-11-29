/**
 * Apple Health activity (ASC-73): daily totals, workouts from other apps, and
 * the "use this workout" prompt that links one to the planned session.
 */
import { Link } from "expo-router";
import { Pressable, Text, View } from "react-native";

import { Card, Eyebrow } from "@/components/ui";
import { alpha, COLORS } from "@/lib/format";
import { suggestableWorkouts } from "@/lib/healthkit/mapping";
import { kmToDisplay } from "@/lib/units";
import type { ActivityCredit, ActivityDay, ActivityWorkout, DistanceUnit } from "@/lib/types";

const time = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

export function creditLabel(credit: ActivityCredit): string {
  return credit === "workout" ? "Health workout counts toward your streak" : "Step goal reached — counts toward your streak";
}

function Total({ value, unit, label }: { value: string; unit?: string; label: string }) {
  return (
    <View className="min-w-[30%] flex-1">
      <Text className="font-mono text-xl font-medium text-text">
        {value}
        {unit ? <Text className="text-xs text-faint"> {unit}</Text> : null}
      </Text>
      <Eyebrow className="mt-1">{label}</Eyebrow>
    </View>
  );
}

export function WorkoutRow({ w }: { w: ActivityWorkout }) {
  return (
    <View className="flex-row items-center justify-between rounded-xl border border-line bg-surface-2 px-4 py-3">
      <View className="flex-1">
        <Text className="font-medium text-text">{w.name}</Text>
        <Text className="text-xs text-faint">
          {[w.source_name, time(w.start)].filter(Boolean).join(" · ")}
        </Text>
      </View>
      <Text className="font-mono text-muted">
        {w.duration_minutes} min{w.energy_kcal != null ? ` · ${w.energy_kcal} kcal` : ""}
      </Text>
    </View>
  );
}

/** Steps, distance, exercise, energy, stand + workouts. Renders nothing if the day is empty. */
export function ActivitySummary({
  activity,
  stepGoal,
  distanceUnit,
  credit,
  showWorkouts = true,
  bare = false,
}: {
  activity: ActivityDay | null | undefined;
  stepGoal: number;
  distanceUnit: DistanceUnit;
  /** Set when this activity credits the day. */
  credit?: ActivityCredit | null;
  showWorkouts?: boolean;
  /** Without the card chrome (for nesting in another card). */
  bare?: boolean;
}) {
  if (!activity) return null;
  const { steps, distance_m, exercise_minutes, active_energy_kcal, stand_hours, workouts } = activity;
  const hasTotals = [steps, distance_m, exercise_minutes, active_energy_kcal, stand_hours].some((v) => v != null);
  if (!hasTotals && workouts.length === 0) return null;

  const pct = stepGoal > 0 && steps != null ? Math.min(1, steps / stepGoal) : null;
  const body = (
    <View className="gap-4">
      <View className="flex-row items-center justify-between">
        <Eyebrow color={COLORS.rose}>Activity · Apple Health</Eyebrow>
      </View>
      {credit && (
        <Text className="self-start rounded-lg px-3 py-1.5 text-xs" style={{ color: COLORS.amber, backgroundColor: alpha(COLORS.amber, 0.12) }}>
          ✓ {creditLabel(credit)}
        </Text>
      )}
      {steps != null && (
        <View>
          <View className="flex-row items-end justify-between">
            <Text className="font-mono text-2xl font-medium text-text">
              {steps.toLocaleString()}
              <Text className="text-sm text-faint"> steps</Text>
            </Text>
            {stepGoal > 0 && <Text className="font-mono text-xs text-faint">goal {stepGoal.toLocaleString()}</Text>}
          </View>
          {pct != null && (
            <View className="mt-2 h-2 overflow-hidden rounded-full bg-surface-2">
              <View className="h-2 rounded-full" style={{ width: `${pct * 100}%`, backgroundColor: pct >= 1 ? COLORS.go : COLORS.ember }} />
            </View>
          )}
        </View>
      )}
      {hasTotals && (
        <View className="flex-row flex-wrap gap-y-3">
          {distance_m != null && <Total value={String(kmToDisplay(distance_m / 1000, distanceUnit))} unit={distanceUnit} label="Walk + run" />}
          {exercise_minutes != null && <Total value={String(exercise_minutes)} unit="min" label="Exercise" />}
          {active_energy_kcal != null && <Total value={String(active_energy_kcal)} unit="kcal" label="Active energy" />}
          {stand_hours != null && <Total value={String(stand_hours)} unit="h" label="Stand" />}
        </View>
      )}
      {showWorkouts && workouts.length > 0 && (
        <View className="gap-2">
          <Eyebrow>Workouts</Eyebrow>
          {workouts.map((w) => (
            <WorkoutRow key={w.uuid} w={w} />
          ))}
        </View>
      )}
    </View>
  );
  return bare ? body : <Card>{body}</Card>;
}

/**
 * On an unlogged planned day with Health workouts from other apps: one tap to
 * open Log with that workout pre-linked (confirm-first; nothing is logged yet).
 */
export function HealthWorkoutPrompt({
  workouts,
  sessionDate,
  linkedUuid,
}: {
  workouts: ActivityWorkout[];
  sessionDate: string;
  linkedUuid?: string | null;
}) {
  const options = suggestableWorkouts(workouts, linkedUuid);
  if (options.length === 0) return null;
  return (
    <Card style={{ borderColor: COLORS.rose }} className="gap-3">
      <View>
        <Eyebrow color={COLORS.rose}>Apple Health</Eyebrow>
        <Text className="mt-1 text-lg text-text">Did this instead?</Text>
        <Text className="text-sm text-muted">Log it against today's session with heart rate and energy from Health.</Text>
      </View>
      {options.map((w) => (
        <Link key={w.uuid} href={{ pathname: "/log", params: { date: sessionDate, workout: w.uuid } }} asChild>
          <Pressable accessibilityLabel={`Use ${w.name} workout`}>
            <WorkoutRow w={w} />
          </Pressable>
        </Link>
      ))}
    </Card>
  );
}

/** A visible note when the last Apple Health sync failed. */
export function HealthSyncError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <Text className="rounded-xl border border-line bg-surface-2 px-4 py-3 text-sm" style={{ color: COLORS.rose }}>
      Couldn't sync with Apple Health: {message}. We'll retry next time you open the app; or try Settings › Sync with Health.
    </Text>
  );
}
