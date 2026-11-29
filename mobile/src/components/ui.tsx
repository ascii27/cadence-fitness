/** Small styling primitives shared by every screen (NativeWind classes). */
import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, ScrollView, Text, View, type PressableProps, type ViewProps } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { alpha, COLORS } from "@/lib/format";

export function Screen({ children, scroll = true }: { children: ReactNode; scroll?: boolean }) {
  return (
    <SafeAreaView edges={["top"]} className="flex-1 bg-ink">
      {scroll ? (
        <ScrollView className="flex-1" contentContainerClassName="px-5 pb-16 pt-4 gap-4" keyboardShouldPersistTaps="handled">
          {children}
        </ScrollView>
      ) : (
        <View className="flex-1 px-5 pt-4">{children}</View>
      )}
    </SafeAreaView>
  );
}

export function Card({ className = "", style, ...rest }: ViewProps & { className?: string }) {
  return <View className={`rounded-card border border-line bg-surface p-5 ${className}`} style={style} {...rest} />;
}

export function Eyebrow({ children, className = "", color }: { children: ReactNode; className?: string; color?: string }) {
  return (
    <Text className={`text-[11px] font-semibold uppercase tracking-widest text-faint ${className}`} style={color ? { color } : undefined}>
      {children}
    </Text>
  );
}

export function H1({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <Text className={`text-2xl font-bold text-text ${className}`}>{children}</Text>;
}

export function Body({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <Text className={`text-base text-muted ${className}`}>{children}</Text>;
}

type ButtonProps = PressableProps & {
  title: string;
  variant?: "primary" | "secondary" | "ghost";
  loading?: boolean;
  className?: string;
};

export function Button({ title, variant = "primary", loading, disabled, className = "", ...rest }: ButtonProps) {
  const base = "min-h-[52px] flex-row items-center justify-center rounded-full px-6";
  const styles = {
    primary: "bg-ember",
    secondary: "border border-line bg-surface-2",
    ghost: "",
  }[variant];
  const text = { primary: "text-ink font-semibold text-lg", secondary: "text-muted font-medium", ghost: "text-ember font-medium" }[variant];
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled || loading}
      className={`${base} ${styles} ${disabled ? "opacity-50" : ""} ${className}`}
      style={({ pressed }) => ({ transform: [{ scale: pressed ? 0.98 : 1 }] })}
      {...rest}
    >
      {loading ? <ActivityIndicator color={variant === "primary" ? COLORS.ink : COLORS.muted} /> : <Text className={text}>{title}</Text>}
    </Pressable>
  );
}

/** Selectable option tile (status, units, equipment…). */
export function Choice({
  label,
  hint,
  active,
  color = COLORS.ember,
  onPress,
  disabled,
  className = "",
}: {
  label: string;
  hint?: string;
  active: boolean;
  color?: string;
  onPress: () => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active, disabled }}
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      className={`min-h-[52px] flex-1 justify-center rounded-xl border px-3 py-2 ${disabled ? "opacity-60" : ""} ${className}`}
      style={{
        borderColor: active ? color : COLORS.line,
        backgroundColor: active ? alpha(color, 0.12) : COLORS.surface2,
      }}
    >
      <Text className="font-medium" style={{ color: active ? color : COLORS.muted }}>
        {label}
      </Text>
      {hint ? <Text className="text-[11px] uppercase tracking-widest text-faint">{hint}</Text> : null}
    </Pressable>
  );
}

export function Dot({ color, size = 10 }: { color: string; size?: number }) {
  return <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color }} />;
}

export function Skeleton({ height = 160 }: { height?: number }) {
  return <View className="w-full rounded-card bg-surface-2 opacity-60" style={{ height }} />;
}

export function ErrorText({ children }: { children: ReactNode }) {
  return <Text className="text-rose">{children}</Text>;
}
