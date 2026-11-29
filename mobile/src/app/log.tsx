import Slider from "@react-native-community/slider";
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";

import { StarRating, Stepper } from "@/components/bits";
import { Button, Card, Choice, ErrorText, Eyebrow, H1, Screen, Skeleton } from "@/components/ui";
import { COLORS, shortDate, STATUS_COLOR, titleCase, todayISO } from "@/lib/format";
import { activityName, durationMinutes, type PlainWorkout } from "@/lib/healthkit/mapping";
import { externalWorkoutsOn, workoutMetrics } from "@/lib/healthkit/sync";
import { useDay, useLogWorkout } from "@/lib/queries";
import type { HealthMetrics, Status, TodayResponse } from "@/lib/types";

const STATUSES: Status[] = ["completed", "partial", "missed"];

export default function LogScreen() {
  const { date, workout } = useLocalSearchParams<{ date?: string; workout?: string }>();
  const target = typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : todayISO();
  const day = useDay(target, todayISO());
  return (
    <Screen>
      {day.isLoading || !day.data ? <Skeleton height={400} /> : <LogForm key={target} data={day.data} target={target} preselect={typeof workout === "string" ? workout : undefined} />}
    </Screen>
  );
}

interface Linked {
  workout: PlainWorkout;
  metrics: HealthMetrics;
}

function WorkoutPicker({ workouts, onPick, busy }: { workouts: PlainWorkout[]; onPick: (w: PlainWorkout) => void; busy: boolean }) {
  return (
    <Card style={{ borderColor: COLORS.rose }}>
      <Eyebrow color={COLORS.rose}>Apple Health</Eyebrow>
      <Text className="mt-1 text-lg text-text">Use workout from Health</Text>
      <View className="mt-3 gap-2">
        {workouts.map((w) => (
          <Pressable
            key={w.uuid}
            disabled={busy}
            onPress={() => onPick(w)}
            accessibilityLabel={`Use ${activityName(w.activityType)} workout`}
            className="flex-row items-center justify-between rounded-xl border border-line bg-surface-2 px-4 py-3"
          >
            <View>
              <Text className="font-medium text-text">{activityName(w.activityType)}</Text>
              <Text className="text-xs text-faint">
                {w.sourceName} · {w.startDate.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
              </Text>
            </View>
            <Text className="font-mono text-muted">{durationMinutes(w)} min</Text>
          </Pressable>
        ))}
      </View>
    </Card>
  );
}

function LogForm({ data, target, preselect }: { data: TodayResponse; target: string; preselect?: string }) {
  const save = useLogWorkout();
  const { session, log: existing } = data;
  const isPast = data.relativity === "past";
  const isFallback = session.swap_reason === "office_day";
  const isAmrap = session.modality === "amrap" || session.session_type === "strength";
  const planned = session.duration_minutes ?? 30;

  const [status, setStatus] = useState<Status>((existing?.status as Status | null) ?? (isFallback ? "partial" : "completed"));
  const [duration, setDuration] = useState(existing?.duration_minutes ?? planned);
  const [touched, setTouched] = useState(existing?.duration_minutes != null);
  const [rounds, setRounds] = useState(existing?.rounds_completed ?? 0);
  const [rating, setRating] = useState<number | null>(existing?.rating ?? null);
  const [notes, setNotes] = useState(existing?.notes ?? "");

  // Health workouts for this day (only offered when nothing is logged yet).
  const [healthWorkouts, setHealthWorkouts] = useState<PlainWorkout[]>([]);
  const [linked, setLinked] = useState<Linked | null>(null);
  const [linking, setLinking] = useState(false);
  const [healthError, setHealthError] = useState<string | null>(null);
  useEffect(() => {
    if (existing?.status) return;
    let cancelled = false;
    externalWorkoutsOn(target)
      .then((ws) => {
        if (cancelled) return;
        setHealthWorkouts(ws);
        // Opened from Today's "Did this instead?" prompt: link that workout.
        const chosen = preselect ? ws.find((w) => w.uuid === preselect) : undefined;
        if (chosen) void pick(chosen);
        else if (preselect) setHealthError("That workout is no longer in Apple Health.");
      })
      .catch((e) => !cancelled && setHealthError(e instanceof Error ? e.message : "Couldn't read Apple Health."));
    return () => {
      cancelled = true;
    };
    // pick is stable enough for a one-shot preselect; re-running on it would re-link.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, existing?.status, preselect]);

  async function pick(w: PlainWorkout) {
    setLinking(true);
    try {
      const metrics = await workoutMetrics(w.uuid).catch(() => ({ avg_hr_bpm: null, max_hr_bpm: null, active_energy_kcal: null, hrv_ms: null }));
      setLinked({ workout: w, metrics });
      setDuration(durationMinutes(w));
      setTouched(true);
      if (status === "missed") setStatus("completed");
    } finally {
      setLinking(false);
    }
  }

  const effectiveDuration = useMemo(() => (touched ? duration : status === "missed" ? 0 : planned), [touched, duration, status, planned]);

  function submit() {
    save.mutate({
      previous: existing,
      body: {
        status,
        duration_minutes: effectiveDuration,
        session_date: target,
        session_type: session.session_type,
        label: session.label ?? undefined,
        rounds_completed: isAmrap && status !== "missed" ? rounds : null,
        rating,
        notes: notes.trim() || null,
        swap_reason: session.swapped ? session.swap_reason : null,
        ...(linked
          ? { source: "healthkit" as const, health_metrics: linked.metrics, healthkit_workout_id: linked.workout.uuid }
          : {}),
      },
    });
  }

  if (save.isSuccess) {
    const r = save.data;
    return (
      <Card className="items-center p-8">
        <Text className="text-4xl text-go">✓</Text>
        <Text className="mt-4 text-2xl font-bold text-text">{r.queued ? "Saved offline" : "Logged"}</Text>
        {r.queued ? (
          <Text className="mt-2 text-center text-muted">It'll sync automatically when you're back online.</Text>
        ) : (
          <>
            <Text className="mt-2 text-muted">
              Streak now <Text className="font-mono text-ember">{r.streak}</Text> days.
            </Text>
            {r.milestone_hit ? <Text className="mt-3 text-ember">🔥 {r.milestone_hit}-day milestone!</Text> : null}
          </>
        )}
        <Button title="Done" className="mt-7 self-stretch" onPress={() => router.back()} />
      </Card>
    );
  }

  return (
    <View className="gap-6">
      <View className="flex-row items-center justify-between">
        <View className="flex-1">
          <Eyebrow>{isPast ? "Log past session" : "Log workout"}</Eyebrow>
          <H1 className="mt-1">{session.label ?? "Session"}</H1>
        </View>
        <Text className="rounded-lg border border-line bg-surface-2 px-3 py-1.5 font-mono text-sm text-muted">{shortDate(target)}</Text>
      </View>

      {isFallback && (
        <Text className="rounded-xl border border-line bg-surface-2 px-4 py-3 text-sm text-sky">
          ↷ Office-day fallback — a completed fallback counts as a partial.
        </Text>
      )}

      {healthError && <ErrorText>Apple Health: {healthError}</ErrorText>}
      {!linked && healthWorkouts.length > 0 && <WorkoutPicker workouts={healthWorkouts} onPick={pick} busy={linking} />}
      {linked && (
        <View className="flex-row items-center justify-between rounded-xl border border-line bg-surface-2 px-4 py-3">
          <Text className="text-sm text-muted">
            ♥ {activityName(linked.workout.activityType)} from Health
            {linked.metrics.avg_hr_bpm != null ? ` · avg ${linked.metrics.avg_hr_bpm} bpm` : ""}
            {linked.metrics.active_energy_kcal != null ? ` · ${linked.metrics.active_energy_kcal} kcal` : ""}
          </Text>
          <Pressable onPress={() => setLinked(null)}>
            <Eyebrow color={COLORS.ember}>Unlink</Eyebrow>
          </Pressable>
        </View>
      )}

      <View>
        <Eyebrow className="mb-2.5">Status</Eyebrow>
        <View className="flex-row gap-2">
          {STATUSES.map((s) => (
            <Choice key={s} label={titleCase(s)} active={status === s} color={STATUS_COLOR[s]} onPress={() => setStatus(s)} />
          ))}
        </View>
      </View>

      {status !== "missed" && (
        <>
          <View>
            <View className="mb-2.5 flex-row items-center justify-between">
              <Eyebrow>Duration</Eyebrow>
              <Text className="font-mono text-lg text-text">
                {effectiveDuration}
                <Text className="text-faint"> min</Text>
              </Text>
            </View>
            <Slider
              minimumValue={0}
              maximumValue={180}
              step={1}
              value={effectiveDuration}
              minimumTrackTintColor={COLORS.ember}
              maximumTrackTintColor={COLORS.line}
              onValueChange={(v) => {
                setTouched(true);
                setDuration(Math.round(v));
              }}
            />
          </View>
          {isAmrap && (
            <View>
              <Eyebrow className="mb-2.5">Rounds completed</Eyebrow>
              <Stepper value={rounds} onChange={setRounds} label="rounds" />
            </View>
          )}
          <View>
            <Eyebrow className="mb-2.5">How did it feel?</Eyebrow>
            <StarRating value={rating} onChange={setRating} />
          </View>
        </>
      )}

      <View>
        <Eyebrow className="mb-2.5">Notes</Eyebrow>
        <TextInput
          value={notes}
          onChangeText={setNotes}
          multiline
          placeholder="Anything worth telling Eva — tightness, energy, terrain…"
          placeholderTextColor={COLORS.faint}
          className="min-h-[88px] rounded-xl border border-line bg-surface-2 p-4 text-text"
        />
      </View>

      {save.isError && <ErrorText>Couldn't save. Try again.</ErrorText>}
      <View className="flex-row gap-3">
        <Button title="Cancel" variant="secondary" className="flex-1" onPress={() => router.back()} />
        <Button title="Save" className="flex-[2]" loading={save.isPending} onPress={submit} />
      </View>
    </View>
  );
}
