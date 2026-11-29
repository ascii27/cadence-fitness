import { Pressable, Text, View } from "react-native";

import { COLORS, isoOf, STATUS_COLOR } from "@/lib/format";
import type { SessionLog, Status } from "@/lib/types";

const DAY_LABELS = ["M", "T", "W", "T", "F", "S", "S"];

export function heatmapColumns(logs: SessionLog[], weeks: number, today = new Date()) {
  const statusByDate = new Map<string, Status>();
  for (const l of logs) if (l.status) statusByDate.set(l.session_date, l.status);
  const t = new Date(today);
  t.setHours(0, 0, 0, 0);
  const monday = new Date(t);
  monday.setDate(t.getDate() - ((t.getDay() + 6) % 7));
  const start = new Date(monday);
  start.setDate(monday.getDate() - (weeks - 1) * 7);
  const cols: { date: string; future: boolean; status?: Status }[][] = [];
  for (let w = 0; w < weeks; w++) {
    const col = [];
    for (let d = 0; d < 7; d++) {
      const cell = new Date(start);
      cell.setDate(start.getDate() + w * 7 + d);
      const iso = isoOf(cell);
      col.push({ date: iso, future: cell > t, status: statusByDate.get(iso) });
    }
    cols.push(col);
  }
  return cols;
}

export function CalendarHeatmap({
  logs,
  weeks = 12,
  selected,
  onSelect,
}: {
  logs: SessionLog[];
  weeks?: number;
  selected: string | null;
  onSelect: (d: string) => void;
}) {
  const cols = heatmapColumns(logs, weeks);
  return (
    <View className="flex-row gap-2">
      <View className="justify-between py-[2px]">
        {DAY_LABELS.map((d, i) => (
          <Text key={i} className="h-[16px] text-[9px] leading-[16px] text-faint">
            {d}
          </Text>
        ))}
      </View>
      <View className="flex-1 flex-row justify-between">
        {cols.map((col, ci) => (
          <View key={ci} className="gap-[4px]">
            {col.map((cell) => (
              <Pressable
                key={cell.date}
                disabled={cell.future}
                onPress={() => onSelect(cell.date)}
                accessibilityLabel={cell.date}
                style={{
                  width: 16,
                  height: 16,
                  borderRadius: 3,
                  backgroundColor: cell.status ? STATUS_COLOR[cell.status] : COLORS.surface2,
                  opacity: cell.future ? 0.25 : 1,
                  borderWidth: selected === cell.date ? 1.5 : 0,
                  borderColor: COLORS.text,
                }}
              />
            ))}
          </View>
        ))}
      </View>
    </View>
  );
}
