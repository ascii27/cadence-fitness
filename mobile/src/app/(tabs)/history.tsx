import { Link } from "expo-router";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";

import { ActivitySummary } from "@/components/activity";
import { TypeBadge } from "@/components/bits";
import { CalendarHeatmap, heatmapRange } from "@/components/CalendarHeatmap";
import { Card, Dot, Eyebrow, H1, Screen, Skeleton } from "@/components/ui";
import { useAuth } from "@/lib/auth";
import { COLORS, shortDate, STATUS_COLOR, titleCase, todayISO, weekdayLong } from "@/lib/format";
import { useActivityRange, useAdherence, useDay, useHistory } from "@/lib/queries";
import type { SessionLog, SessionType } from "@/lib/types";

const FILTERS: { value: SessionType | "all"; label: string }[] = [
  { value: "all", label: "All" },
  { value: "run", label: "Run" },
  { value: "strength", label: "Strength" },
  { value: "mobility", label: "Mobility" },
];

function Stat({ value, label, accent }: { value: string | number; label: string; accent?: string }) {
  return (
    <Card className="flex-1 p-4">
      <Text className="font-mono text-3xl font-medium" style={{ color: accent ?? COLORS.text }}>
        {value}
      </Text>
      <Eyebrow className="mt-1">{label}</Eyebrow>
    </Card>
  );
}

export default function HistoryScreen() {
  const history = useHistory();
  const adherence = useAdherence();
  const [filter, setFilter] = useState<SessionType | "all">("all");
  const [selected, setSelected] = useState<string | null>(null);
  const { user } = useAuth();
  const range = useMemo(() => heatmapRange(12), []);
  const activity = useActivityRange(range.start, range.end);
  const activityDates = useMemo(
    () => new Set((activity.data ?? []).filter((a) => a.credit).map((a) => a.activity_date)),
    [activity.data],
  );

  const logs = useMemo(() => (history.data ?? []).filter((l) => l.status != null), [history.data]);
  const byDate = useMemo(() => {
    const m = new Map<string, SessionLog>();
    for (const l of logs) if (!m.has(l.session_date)) m.set(l.session_date, l);
    return m;
  }, [logs]);
  const filtered = filter === "all" ? logs : logs.filter((l) => l.session_type === filter);
  const sel = selected ? byDate.get(selected) : undefined;
  const week = adherence.data?.weeks.at(-1);

  return (
    <Screen>
      <H1>History</H1>
      {adherence.isLoading ? (
        <Skeleton height={96} />
      ) : (
        <View className="flex-row gap-3">
          <Stat value={adherence.data?.current_streak ?? 0} label="Streak" accent={COLORS.ember} />
          <Stat value={adherence.data?.longest_streak ?? 0} label="Longest" />
          <Stat value={week ? `${week.completed}/${week.planned}` : "—"} label="This week" accent={COLORS.go} />
        </View>
      )}

      <Card>
        <Eyebrow className="mb-4">Last 12 weeks</Eyebrow>
        {history.isLoading ? <Skeleton height={120} /> : <CalendarHeatmap logs={logs} selected={selected} onSelect={setSelected} activityDates={activityDates} />}
        <View className="mt-4 flex-row flex-wrap gap-3">
          {(["completed", "partial", "missed", "swapped"] as const).map((s) => (
            <View key={s} className="flex-row items-center gap-1.5">
              <Dot color={STATUS_COLOR[s]} />
              <Text className="text-xs text-faint">{titleCase(s)}</Text>
            </View>
          ))}
          <View className="flex-row items-center gap-1.5">
            <View style={{ width: 10, height: 10, borderRadius: 2, borderWidth: 1.5, borderColor: STATUS_COLOR.partial }} />
            <Text className="text-xs text-faint">Health activity</Text>
          </View>
        </View>
      </Card>

      {adherence.data && adherence.data.weeks.length > 0 && (
        <Card>
          <Eyebrow className="mb-3">Weekly</Eyebrow>
          {adherence.data.weeks.slice(-6).reverse().map((w) => {
            const pct = w.planned ? Math.min(1, w.completed / w.planned) : 0;
            return (
              <View key={w.week_start} className="mb-2 flex-row items-center gap-3">
                <Text className="w-16 font-mono text-xs text-faint">{shortDate(w.week_start)}</Text>
                <View className="h-2 flex-1 overflow-hidden rounded-full bg-surface-2">
                  <View className="h-2 rounded-full bg-go" style={{ width: `${pct * 100}%` }} />
                </View>
                <Text className="w-10 text-right font-mono text-xs text-muted">
                  {w.completed}/{w.planned}
                </Text>
              </View>
            );
          })}
        </Card>
      )}

      {selected && (
        <Card>
          <View className="flex-row items-center justify-between">
            <View>
              <Eyebrow>{weekdayLong(selected)}</Eyebrow>
              <Text className="mt-0.5 text-lg text-text">{shortDate(selected)}</Text>
            </View>
            <Pressable onPress={() => setSelected(null)} accessibilityLabel="Close day">
              <Text className="text-faint">✕</Text>
            </Pressable>
          </View>
          {sel ? (
            <View className="mt-4 gap-2.5">
              <View className="flex-row items-center gap-2">
                <Dot color={STATUS_COLOR[sel.status!]} />
                <Text className="font-medium text-text">{titleCase(sel.status!)}</Text>
                <Text className="text-faint">· {sel.label}</Text>
                {sel.variant === "fallback" && <Text className="text-xs text-sky">↷ Office fallback</Text>}
              </View>
              <View className="flex-row gap-4">
                {sel.duration_minutes != null && <Text className="font-mono text-sm text-muted">{sel.duration_minutes} min</Text>}
                {sel.rounds_completed != null && <Text className="font-mono text-sm text-muted">{sel.rounds_completed} rounds</Text>}
                {sel.rating != null && <Text className="text-sm text-amber">{"★".repeat(sel.rating)}</Text>}
                {sel.health_metrics?.avg_hr_bpm != null && <Text className="font-mono text-sm text-rose">♥ {sel.health_metrics.avg_hr_bpm}</Text>}
              </View>
              {sel.notes ? <Text className="text-sm text-muted">"{sel.notes}"</Text> : null}
              <Link href={{ pathname: "/log", params: { date: selected } }}>
                <Eyebrow color={COLORS.ember}>Edit</Eyebrow>
              </Link>
            </View>
          ) : (
            <View className="mt-4">
              <Text className="text-muted">No session logged this day.</Text>
              <SelectedDayCredit date={selected} />
              <Link href={{ pathname: "/log", params: { date: selected } }} className="mt-2">
                <Eyebrow color={COLORS.ember}>Log missed workout</Eyebrow>
              </Link>
            </View>
          )}
          <View className="mt-4">
            <ActivitySummary
              bare
              activity={(activity.data ?? []).find((a) => a.activity_date === selected)}
              stepGoal={user?.step_goal ?? 10000}
              distanceUnit={user?.units_distance ?? "km"}
            />
          </View>
        </Card>
      )}

      <View className="flex-row gap-2">
        {FILTERS.map((f) => (
          <Pressable
            key={f.value}
            onPress={() => setFilter(f.value)}
            className="rounded-full border px-3.5 py-1.5"
            style={{
              borderColor: filter === f.value ? COLORS.lineBright : COLORS.line,
              backgroundColor: filter === f.value ? COLORS.surface2 : "transparent",
            }}
          >
            <Text style={{ color: filter === f.value ? COLORS.text : COLORS.faint }}>{f.label}</Text>
          </Pressable>
        ))}
      </View>
      {history.isLoading ? (
        <Skeleton height={160} />
      ) : filtered.length === 0 ? (
        <Text className="py-8 text-center text-faint">No sessions logged yet.</Text>
      ) : (
        <View className="gap-2">
          {filtered.map((l) => (
            <Pressable
              key={l.log_id}
              onPress={() => setSelected(l.session_date)}
              className="flex-row items-center justify-between rounded-xl border border-line bg-surface px-4 py-3"
            >
              <View className="flex-row items-center gap-3">
                <Dot color={l.status ? STATUS_COLOR[l.status] : COLORS.faint} />
                <View>
                  <Text className="font-medium text-text">
                    {l.label ?? titleCase(l.session_type)}
                    {l.variant === "fallback" ? <Text className="text-xs text-sky"> ↷ fallback</Text> : null}
                  </Text>
                  <Text className="font-mono text-xs text-faint">{shortDate(l.session_date)}</Text>
                </View>
              </View>
              <View className="flex-row items-center gap-3">
                {l.duration_minutes != null && <Text className="font-mono text-sm text-muted">{l.duration_minutes}m</Text>}
                <TypeBadge type={l.session_type} />
              </View>
            </Pressable>
          ))}
        </View>
      )}
    </Screen>
  );
}

/** Whether Health activity credited this unlogged day (planned days only; the server decides). */
function SelectedDayCredit({ date }: { date: string }) {
  const day = useDay(date, todayISO());
  const credit = day.data?.activity_credit;
  if (!credit) return null;
  return (
    <Text className="mt-1 text-sm" style={{ color: COLORS.amber }}>
      Counted as partial: {credit === "workout" ? "a workout in Apple Health" : "step goal reached"}.
    </Text>
  );
}
