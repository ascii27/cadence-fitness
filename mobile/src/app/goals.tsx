import { useState } from "react";
import { Text, View } from "react-native";

import { TypeBadge } from "@/components/bits";
import { Button, Card, Choice, ErrorText, Eyebrow, Screen, Skeleton } from "@/components/ui";
import { COLORS, humanGoal, titleCase } from "@/lib/format";
import { GOAL_OPTIONS, MAX_GOALS, toggleGoal } from "@/lib/onboarding";
import { useGoals, useRoutine, useSaveGoals } from "@/lib/queries";
import type { Goals } from "@/lib/types";

export default function GoalsScreen() {
  const goals = useGoals();
  if (goals.isLoading || !goals.data) {
    return (
      <Screen>
        <Skeleton height={300} />
      </Screen>
    );
  }
  // Re-seed the editor whenever the server's goals change (e.g. Eva updated them).
  return <GoalsEditor key={goals.data.updated_at} goals={goals.data} />;
}

function GoalsEditor({ goals: saved }: { goals: Goals }) {
  const goals = { data: saved };
  const routine = useRoutine();
  const save = useSaveGoals();
  const [draft, setDraft] = useState<string[]>(saved.goals);

  const c = goals.data.constraints as Record<string, unknown>;
  const options = [...GOAL_OPTIONS, ...draft.filter((g) => !GOAL_OPTIONS.some((o) => o.key === g)).map((g) => ({ key: g, label: humanGoal(g) }))];
  const dirty = draft.join() !== goals.data.goals.join();
  const rows: [string, string | null][] = [
    ["Days per week", c.days_per_week != null ? String(c.days_per_week) : null],
    ["Minutes per session", c.minutes_per_session != null ? `${c.minutes_per_session} min` : null],
    ["Equipment", typeof c.equipment === "string" ? titleCase(c.equipment) : null],
    ["Protect", Array.isArray(c.protect) && c.protect.length ? (c.protect as string[]).map(titleCase).join(", ") : null],
    ["Rest days", Array.isArray(c.rest_days) ? (c.rest_days as string[]).map(titleCase).join(", ") : null],
    ["Strength cap", c.strength_cap_minutes != null ? `${c.strength_cap_minutes} min` : null],
  ];

  return (
    <Screen>
      <Card className="gap-3">
        <Eyebrow>Goals (up to {MAX_GOALS})</Eyebrow>
        <View className="flex-row flex-wrap gap-2">
          {options.map((g) => (
            <Choice key={g.key} label={g.label} active={draft.includes(g.key)} className="min-w-[45%]" onPress={() => setDraft((d) => toggleGoal(d, g.key))} />
          ))}
        </View>
        {save.isError && <ErrorText>Couldn't save.</ErrorText>}
        <Button title="Save goals" disabled={!dirty || draft.length === 0} loading={save.isPending} onPress={() => save.mutate({ goals: draft })} />
      </Card>

      <Card>
        <Eyebrow>Constraints</Eyebrow>
        {rows
          .filter(([, v]) => v != null)
          .map(([k, v]) => (
            <View key={k} className="mt-3 flex-row justify-between border-t border-line pt-3">
              <Text className="text-muted">{k}</Text>
              <Text className="font-medium text-text">{v}</Text>
            </View>
          ))}
      </Card>

      <Card>
        <Eyebrow>This week's routine</Eyebrow>
        {routine.isLoading ? (
          <Skeleton height={160} />
        ) : (
          routine.data?.days.map((d) => (
            <View key={d.day_of_week} className="flex-row items-center justify-between border-b border-line py-2.5">
              <View className="flex-row items-center gap-3">
                <Text className="w-9 text-[11px] uppercase tracking-widest text-faint">{titleCase(d.day_of_week).slice(0, 3)}</Text>
                <Text className={d.session_type === "rest" ? "text-faint" : "font-medium text-text"}>{d.label ?? titleCase(d.session_type)}</Text>
              </View>
              <View className="flex-row items-center gap-3">
                {d.duration_minutes != null && <Text className="font-mono text-sm text-faint">{d.duration_minutes}m</Text>}
                <TypeBadge type={d.session_type} />
              </View>
            </View>
          ))
        )}
      </Card>
      <Text className="px-1 text-xs" style={{ color: COLORS.faint }}>
        Last updated by {titleCase(goals.data.updated_by)} on {new Date(goals.data.updated_at).toLocaleDateString()}.
      </Text>
    </Screen>
  );
}
