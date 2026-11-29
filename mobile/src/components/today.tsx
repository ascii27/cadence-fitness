/** Today-screen components: day nav, session/rest cards, readiness, delay, day context, Eva banner. */
import { Link } from "expo-router";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import { alpha, COLORS, dayDiffFromToday, isoAddDays, relativeDayWord, shortDate, STATUS_COLOR, titleCase, todayISO, weekdayLong } from "@/lib/format";
import { useAcknowledgeRoutine, useDayContext, useDelay, useRevertRoutine, useUndelay } from "@/lib/queries";
import type { DayContext, DerivedSession, Readiness, Relativity, SessionLog, TodayResponse } from "@/lib/types";

import { StreakMeter, TypeBadge } from "./bits";
import { ExerciseList } from "./exercises";
import { Button, Card, Choice, Dot, Eyebrow } from "./ui";

export function DayNav({ dateIso, onChange }: { dateIso: string; onChange: (iso: string) => void }) {
  const isToday = dayDiffFromToday(dateIso) === 0;
  const arrow = "h-11 w-11 items-center justify-center rounded-full border border-line bg-surface-2";
  return (
    <View className="flex-row items-center justify-between">
      <Pressable accessibilityLabel="Previous day" onPress={() => onChange(isoAddDays(dateIso, -1))} className={arrow}>
        <Text className="text-xl text-muted">‹</Text>
      </Pressable>
      <Pressable disabled={isToday} onPress={() => onChange(todayISO())} className="items-center px-3">
        <Text className="text-lg font-semibold" style={{ color: isToday ? COLORS.text : COLORS.ember }}>
          {relativeDayWord(dateIso)}
        </Text>
        <Text className="text-[11px] uppercase tracking-widest text-faint">
          {shortDate(dateIso)}
          {!isToday && <Text className="text-ember"> · tap for today</Text>}
        </Text>
      </Pressable>
      <Pressable accessibilityLabel="Next day" onPress={() => onChange(isoAddDays(dateIso, 1))} className={arrow}>
        <Text className="text-xl text-muted">›</Text>
      </Pressable>
    </View>
  );
}

const READINESS: { value: Readiness; label: string; hint: string; color: string }[] = [
  { value: "great", label: "Great", hint: "Full send", color: COLORS.go },
  { value: "tired", label: "Tired but OK", hint: "Proceed", color: COLORS.amber },
  { value: "joint_pain", label: "Joint pain", hint: "Swap to mobility", color: COLORS.rose },
];

export function ReadinessCheck({ onAnswer, onSkip, pending }: { onAnswer: (r: Readiness) => void; onSkip: () => void; pending?: boolean }) {
  return (
    <Card>
      <View className="flex-row justify-between">
        <Eyebrow>Readiness</Eyebrow>
        <Pressable onPress={onSkip}>
          <Eyebrow>Skip</Eyebrow>
        </Pressable>
      </View>
      <Text className="mt-1 text-lg text-text">How are you feeling?</Text>
      <View className="mt-4 gap-2.5">
        {READINESS.map((o) => (
          <Pressable
            key={o.value}
            disabled={pending}
            onPress={() => onAnswer(o.value)}
            className="min-h-[52px] flex-row items-center justify-between rounded-xl border border-line bg-surface-2 px-4"
          >
            <View className="flex-row items-center gap-3">
              <Dot color={o.color} />
              <Text className="font-medium text-text">{o.label}</Text>
            </View>
            <Eyebrow>{o.hint}</Eyebrow>
          </Pressable>
        ))}
      </View>
    </Card>
  );
}

export function RestCard({ streak, dateLabel, label, showStreak }: { streak: number; dateLabel: string; label: string | null; showStreak: boolean }) {
  return (
    <Card>
      <View className="flex-row justify-between">
        <Eyebrow>{dateLabel}</Eyebrow>
        <Eyebrow>Recovery</Eyebrow>
      </View>
      <Text className="mt-3 text-3xl font-bold text-text">{label ?? "Rest Day"}</Text>
      <Text className="mt-2 text-muted">No session planned. Recovery is training — protect the joints.</Text>
      {showStreak && (
        <View className="mt-6 border-t border-line pt-5">
          <StreakMeter streak={streak} />
        </View>
      )}
    </Card>
  );
}

export function SessionCard({
  session,
  log,
  dateLabel,
  relativity,
  sessionDate,
}: {
  session: DerivedSession;
  log: SessionLog | null;
  dateLabel: string;
  relativity: Relativity;
  sessionDate: string;
}) {
  const logged = log?.status != null;
  const isFuture = relativity === "future";
  const href = { pathname: "/log", params: { date: sessionDate } } as const;
  return (
    <Card style={{ borderTopColor: COLORS.ember }}>
      <View className="flex-row items-center justify-between">
        <Eyebrow>{dateLabel}</Eyebrow>
        <TypeBadge type={session.session_type} />
      </View>
      <Text className="mt-3 text-3xl font-bold leading-tight text-text">{session.label ?? titleCase(session.session_type)}</Text>
      {session.swapped && (
        <Text
          className="mt-2 self-start rounded-lg bg-surface-2 px-3 py-1.5 text-xs"
          style={{ color: session.swap_reason === "office_day" ? COLORS.sky : COLORS.go }}
        >
          {session.swap_reason === "office_day"
            ? "↷ Office day — minimum-viable session"
            : `↺ Swapped to mobility — ${titleCase(session.swap_reason ?? "")}`}
        </Text>
      )}
      <View className="mt-6 flex-row items-end gap-6">
        {session.duration_minutes != null && (
          <View>
            <Text className="font-mono text-4xl font-medium text-text">
              {session.duration_minutes}
              <Text className="text-base text-faint"> min</Text>
            </Text>
            <Eyebrow className="mt-1.5">{session.modality === "amrap" ? "AMRAP" : "Target"}</Eyebrow>
          </View>
        )}
        {session.hr_cap_bpm != null && (
          <View>
            <Text className="font-mono text-2xl font-medium text-sky">
              ≤{session.hr_cap_bpm}
              <Text className="text-sm text-faint"> bpm</Text>
            </Text>
            <Eyebrow className="mt-1.5">{session.hr_zone ?? "HR cap"}</Eyebrow>
          </View>
        )}
      </View>
      {session.exercises.length > 0 && (
        <View className="mt-6">
          <ExerciseList exercises={session.exercises} />
        </View>
      )}
      {session.progression_rule && (
        <Text className="mt-4 text-sm text-muted">
          <Text className="text-faint">Progression · </Text>
          {session.progression_rule}
        </Text>
      )}
      <View className="mt-7">
        {logged ? (
          <View className="flex-row items-center justify-between rounded-xl border border-line bg-surface-2 px-4 py-3">
            <View className="flex-row items-center gap-2.5">
              <Dot color={STATUS_COLOR[log!.status!]} />
              <Text className="font-medium text-text">{titleCase(log!.status!)}</Text>
              {log!.duration_minutes != null && <Text className="text-sm text-faint">· {log!.duration_minutes} min</Text>}
              {log!.health_metrics?.avg_hr_bpm != null && <Text className="text-sm text-faint">· ♥ {log!.health_metrics.avg_hr_bpm}</Text>}
            </View>
            {!isFuture && (
              <Link href={href}>
                <Eyebrow color={COLORS.ember}>Edit</Eyebrow>
              </Link>
            )}
          </View>
        ) : isFuture ? (
          <View className="items-center rounded-xl border border-dashed border-line px-4 py-3">
            <Eyebrow>Upcoming · preview</Eyebrow>
          </View>
        ) : (
          <Link href={href} asChild>
            <Pressable className="min-h-[56px] items-center justify-center rounded-full bg-ember">
              <Text className="text-lg font-semibold text-ink">{relativity === "today" ? "Log Workout" : "Log this day"}</Text>
            </Pressable>
          </Link>
        )}
      </View>
    </Card>
  );
}

export function DelayControls({ data }: { data: TodayResponse }) {
  const delay = useDelay();
  const undelay = useUndelay();
  const [confirming, setConfirming] = useState(false);

  if (data.delay) {
    const d = data.delay;
    const label = d.direction === "away" ? `Delayed to ${weekdayLong(d.to_date)}` : `Moved from ${weekdayLong(d.from_date)}`;
    return (
      <View className="flex-row items-center justify-between rounded-xl border border-line bg-surface-2 px-4 py-3">
        <Text className="text-sm text-muted">
          <Text className="text-sky">↷ </Text>
          {label}
        </Text>
        <Pressable onPress={() => undelay.mutate(d.delay_id)} disabled={undelay.isPending}>
          <Eyebrow color={COLORS.ember}>{undelay.isPending ? "Undoing…" : "Undo"}</Eyebrow>
        </Pressable>
      </View>
    );
  }
  if (!data.can_delay) return null;
  if (confirming) {
    return (
      <View className="rounded-xl border border-line bg-surface-2 p-4">
        <Text className="text-sm text-muted">Move this session to tomorrow? Tomorrow's plan will be replaced — you can undo.</Text>
        {delay.isError && <Text className="mt-2 text-sm text-rose">Couldn't delay. Try again.</Text>}
        <View className="mt-3 flex-row gap-2">
          <Button title="Cancel" variant="secondary" className="flex-1" onPress={() => setConfirming(false)} />
          <Button
            title="Delay"
            className="flex-1"
            loading={delay.isPending}
            onPress={() => delay.mutate({ session_date: data.session_date, today: todayISO() }, { onSuccess: () => setConfirming(false) })}
          />
        </View>
      </View>
    );
  }
  return <Button title="Delay to tomorrow →" variant="secondary" onPress={() => setConfirming(true)} />;
}

const CONTEXTS: { value: DayContext; label: string; hint: string }[] = [
  { value: "normal", label: "Normal", hint: "Full session" },
  { value: "office_day", label: "Office day", hint: "Minimum viable" },
];

export function DayContextToggle({ sessionDate, current }: { sessionDate: string; current: DayContext }) {
  const mutation = useDayContext();
  return (
    <Card className="p-4">
      <Eyebrow className="mb-2.5">Day context</Eyebrow>
      <View className="flex-row gap-2">
        {CONTEXTS.map((o) => (
          <Choice
            key={o.value}
            label={o.label}
            hint={o.hint}
            active={current === o.value}
            disabled={mutation.isPending}
            onPress={() => current !== o.value && mutation.mutate({ day_context: o.value, session_date: sessionDate })}
          />
        ))}
      </View>
    </Card>
  );
}

export function EvaUpdateBanner({ reason }: { reason: string | null }) {
  const ack = useAcknowledgeRoutine();
  const revert = useRevertRoutine();
  const busy = ack.isPending || revert.isPending;
  return (
    <Card style={{ borderColor: alpha(COLORS.sky, 0.4) }}>
      <View className="flex-row gap-3">
        <View className="h-8 w-8 items-center justify-center rounded-full" style={{ backgroundColor: alpha(COLORS.sky, 0.18) }}>
          <Text className="font-semibold text-sky">E</Text>
        </View>
        <View className="flex-1">
          <Eyebrow color={COLORS.sky}>Eva adjusted your routine</Eyebrow>
          <Text className="mt-1 text-sm text-muted">{reason || "Routine updated."}</Text>
          <View className="mt-4 flex-row gap-2.5">
            <Button title="Keep" variant="secondary" className="flex-1" disabled={busy} onPress={() => ack.mutate()} />
            <Button title="Revert" variant="secondary" className="flex-1" disabled={busy} onPress={() => revert.mutate()} />
          </View>
          {revert.isError && <Text className="mt-2 text-xs text-rose">Revert window has passed.</Text>}
        </View>
      </View>
    </Card>
  );
}
