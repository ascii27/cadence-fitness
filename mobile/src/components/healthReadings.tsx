/** Every Apple Health reading Cadence stored for a day, grouped (Health tab). */
import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import { Card, Eyebrow, Skeleton } from "@/components/ui";
import { COLORS } from "@/lib/format";
import { METRIC_INFO, type MetricGroup } from "@/lib/healthkit/catalog";
import { useHealthMetrics } from "@/lib/queries";

const GROUPS: { group: MetricGroup; title: string }[] = [
  { group: "activity", title: "Activity" },
  { group: "heart", title: "Heart" },
  { group: "body", title: "Body" },
  { group: "sleep", title: "Sleep" },
  { group: "nutrition", title: "Nutrition" },
  { group: "mobility", title: "Mobility" },
  { group: "other", title: "Other" },
];

export function formatReading(value: number, unit: string | null): string {
  if (unit === "min" && value >= 60) return `${Math.floor(value / 60)}h ${Math.round(value % 60)}m`;
  const n = Math.abs(value) >= 100 ? Math.round(value).toLocaleString() : String(Math.round(value * 10) / 10);
  if (!unit || unit === "count") return n;
  return unit === "%" ? `${n}%` : `${n} ${unit}`;
}

export function groupReadings(metrics: Record<string, { value: number; unit: string | null }>) {
  const by = new Map<MetricGroup, { key: string; label: string; text: string }[]>();
  for (const [key, { value, unit }] of Object.entries(metrics)) {
    const info = METRIC_INFO[key] ?? { label: key.replace(/_/g, " "), group: "other" as const };
    const list = by.get(info.group) ?? [];
    list.push({ key, label: info.label, text: formatReading(value, unit) });
    by.set(info.group, list);
  }
  return GROUPS.filter((g) => by.has(g.group)).map((g) => ({ ...g, rows: by.get(g.group)! }));
}

export function HealthReadings({ date }: { date: string }) {
  const q = useHealthMetrics(date);
  const [open, setOpen] = useState<Set<MetricGroup>>(new Set(["heart", "body", "sleep"]));
  if (q.isLoading) return <Skeleton height={120} />;
  const groups = groupReadings(q.data?.metrics ?? {});
  if (groups.length === 0) return null;
  const toggle = (g: MetricGroup) =>
    setOpen((s) => {
      const next = new Set(s);
      if (next.has(g)) next.delete(g);
      else next.add(g);
      return next;
    });
  return (
    <Card className="gap-3">
      <Eyebrow color={COLORS.rose}>From Apple Health</Eyebrow>
      {groups.map(({ group, title, rows }) => (
        <View key={group}>
          <Pressable onPress={() => toggle(group)} className="flex-row items-center justify-between py-1.5" accessibilityLabel={`${title} readings`}>
            <Text className="font-medium text-text">{title}</Text>
            <Text className="text-xs text-faint">
              {rows.length} {open.has(group) ? "▾" : "▸"}
            </Text>
          </Pressable>
          {open.has(group) &&
            rows.map((r) => (
              <View key={r.key} className="flex-row justify-between py-1">
                <Text className="flex-1 text-sm text-muted">{r.label}</Text>
                <Text className="font-mono text-sm text-text">{r.text}</Text>
              </View>
            ))}
        </View>
      ))}
    </Card>
  );
}
