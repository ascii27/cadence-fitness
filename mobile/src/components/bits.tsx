/** Small presentational pieces ported from the web components. */
import { Pressable, Text, View } from "react-native";
import Svg, { Path } from "react-native-svg";

import { alpha, COLORS } from "@/lib/format";
import type { SessionType } from "@/lib/types";

const TYPE_META: Record<SessionType, { label: string; color: string }> = {
  run: { label: "Run", color: COLORS.sky },
  strength: { label: "Strength", color: COLORS.ember },
  mobility: { label: "Mobility", color: COLORS.go },
  rest: { label: "Rest", color: COLORS.faint },
};

export function TypeBadge({ type }: { type: SessionType }) {
  const m = TYPE_META[type] ?? TYPE_META.rest;
  return (
    <View
      className="flex-row items-center gap-1.5 rounded-full border px-2.5 py-1"
      style={{ borderColor: alpha(m.color, 0.35), backgroundColor: alpha(m.color, 0.1) }}
    >
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: m.color }} />
      <Text className="text-[11px] font-semibold uppercase tracking-widest" style={{ color: m.color }}>
        {m.label}
      </Text>
    </View>
  );
}

export function StreakMeter({ streak, label = "Day streak" }: { streak: number; label?: string }) {
  const lit = streak > 0;
  return (
    <View className="flex-row items-center gap-3">
      <View
        className="h-11 w-11 items-center justify-center rounded-full border"
        style={{
          borderColor: lit ? alpha(COLORS.ember, 0.5) : COLORS.line,
          backgroundColor: lit ? alpha(COLORS.ember, 0.14) : "transparent",
        }}
      >
        <Svg width={18} height={18} viewBox="0 0 24 24">
          <Path
            d="M12 2c1 3 4 4.5 4 8a4 4 0 0 1-8 0c0-1 .3-1.8.8-2.5C7 8 6 10 6 12.5a6 6 0 0 0 12 0c0-4.5-3.5-7-6-10.5z"
            fill={lit ? COLORS.ember : COLORS.faint}
          />
        </Svg>
      </View>
      <View>
        <Text className="font-mono text-2xl font-semibold" style={{ color: lit ? COLORS.text : COLORS.muted }}>
          {streak}
        </Text>
        <Text className="text-[11px] uppercase tracking-widest text-faint">{label}</Text>
      </View>
    </View>
  );
}

export function StarRating({ value, onChange }: { value: number | null; onChange: (v: number) => void }) {
  return (
    <View className="flex-row gap-2">
      {[1, 2, 3, 4, 5].map((n) => {
        const active = value != null && n <= value;
        return (
          <Pressable
            key={n}
            accessibilityRole="button"
            accessibilityLabel={`${n} star${n > 1 ? "s" : ""}`}
            onPress={() => onChange(n)}
            className="h-12 w-12 items-center justify-center rounded-xl border bg-surface-2"
            style={{ borderColor: active ? alpha(COLORS.amber, 0.5) : COLORS.line }}
          >
            <Svg width={22} height={22} viewBox="0 0 24 24">
              <Path
                d="M12 2.5l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.9 6.1 21l1.2-6.5L2.5 9.9l6.6-.9z"
                fill={active ? COLORS.amber : "none"}
                stroke={active ? COLORS.amber : COLORS.faint}
                strokeWidth={1.5}
              />
            </Svg>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Stepper({
  value,
  onChange,
  min = 0,
  max = 99,
  step = 1,
  label,
}: {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  label?: string;
}) {
  const clamp = (v: number) => Math.max(min, Math.min(max, v));
  const btn = "h-14 w-14 items-center justify-center rounded-xl border border-line bg-surface-2";
  return (
    <View className="flex-row items-center gap-4">
      <Pressable accessibilityLabel={`decrease ${label ?? ""}`} onPress={() => onChange(clamp(value - step))} className={btn}>
        <Text className="text-2xl text-text">−</Text>
      </Pressable>
      <Text className="w-16 text-center font-mono text-3xl font-medium text-text">{value}</Text>
      <Pressable accessibilityLabel={`increase ${label ?? ""}`} onPress={() => onChange(clamp(value + step))} className={btn}>
        <Text className="text-2xl text-text">+</Text>
      </Pressable>
    </View>
  );
}

export function OfflineBanner({ online, pending }: { online: boolean; pending: number }) {
  if (online && pending === 0) return null;
  return (
    <View className="mx-5 mt-2 flex-row items-center gap-2 rounded-full border border-line bg-surface-2 px-4 py-2">
      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: online ? COLORS.amber : COLORS.rose }} />
      <Text className="text-sm text-muted">
        {online ? `Syncing ${pending} saved change${pending === 1 ? "" : "s"}…` : `Offline${pending ? ` · ${pending} waiting to sync` : ""}`}
      </Text>
    </View>
  );
}
