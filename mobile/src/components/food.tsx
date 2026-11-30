/** Food log UI pieces (ASC-62): day summary, meal sections, search list, form fields. */
import { router } from "expo-router";
import { useState, type ReactNode } from "react";
import { ActivityIndicator, Image, Pressable, Text, TextInput, View } from "react-native";

import { Button, Card, ErrorText, Eyebrow, Skeleton } from "@/components/ui";
import { authHeaders } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { setDraft } from "@/lib/food/draft";
import { useFoodHealthSync } from "@/lib/healthkit/useFoodHealthSync";
import { mealPhotoUrl, searchable, useFoodDay, useFoodSearch } from "@/lib/food/queries";
import { lineNutrients, type ReviewLine } from "@/lib/food/review";
import type { FoodDay, FoodEntry, FoodItem, Meal, SavedMeal, Totals } from "@/lib/food/types";
import { MEAL_LABEL, MEALS } from "@/lib/food/types";
import { amountUnit, formatAmount, formatBasis, fromDisplayAmount, toDisplayAmount } from "@/lib/food/units";
import { alpha, COLORS } from "@/lib/format";
import type { FoodUnits } from "@/lib/types";

export const kcal = (n: number | null | undefined) => (n == null ? "—" : Math.round(n).toLocaleString());
const g = (n: number | null | undefined) => (n == null ? "—" : `${Math.round(n)}`);

/** Photo and label numbers are estimates: always flagged. */
export function isEstimate(source: string): boolean {
  return source === "photo_estimate" || source === "eva_photo";
}

export function EstimateBadge({ confidence }: { confidence?: number | null }) {
  const low = confidence != null && confidence < 0.5;
  return (
    <View className="rounded px-1.5 py-0.5" style={{ backgroundColor: alpha(low ? COLORS.amber : COLORS.sky, 0.15) }}>
      <Text className="text-[10px] font-semibold uppercase tracking-widest" style={{ color: low ? COLORS.amber : COLORS.sky }}>
        Estimate{low ? " · low" : ""}
      </Text>
    </View>
  );
}

/** Entries another app wrote to Apple Health (ASC-86). */
export function HealthBadge() {
  return (
    <View className="rounded px-1.5 py-0.5" style={{ backgroundColor: alpha(COLORS.rose, 0.15) }}>
      <Text className="text-[10px] font-semibold uppercase tracking-widest" style={{ color: COLORS.rose }}>
        Apple Health
      </Text>
    </View>
  );
}

// ---- Fields ----
export function NumberField({
  label, value, onChange, suffix, decimal = true, placeholder = "—",
}: {
  label: string; value: string; onChange: (v: string) => void; suffix?: string | null; decimal?: boolean; placeholder?: string;
}) {
  return (
    <View className="flex-1">
      <Eyebrow className="mb-2">{label}</Eyebrow>
      <View className="flex-row items-center rounded-xl border border-line bg-surface-2">
        <TextInput
          accessibilityLabel={label}
          keyboardType={decimal ? "decimal-pad" : "number-pad"}
          value={value}
          placeholder={placeholder}
          placeholderTextColor={COLORS.faint}
          onChangeText={onChange}
          className="min-h-[52px] flex-1 px-4 font-mono text-lg text-text"
        />
        {suffix ? <Text className="pr-4 text-sm text-faint">{suffix}</Text> : null}
      </View>
    </View>
  );
}

export function TextField({
  label, value, onChange, placeholder, autoFocus,
}: { label: string; value: string; onChange: (v: string) => void; placeholder?: string; autoFocus?: boolean }) {
  return (
    <View>
      <Eyebrow className="mb-2">{label}</Eyebrow>
      <TextInput
        accessibilityLabel={label}
        value={value}
        autoFocus={autoFocus}
        placeholder={placeholder}
        placeholderTextColor={COLORS.faint}
        onChangeText={onChange}
        className="min-h-[52px] rounded-xl border border-line bg-surface-2 px-4 text-base text-text"
      />
    </View>
  );
}

/** Blank → null; else the number (null if unparseable). Accepts "," decimals. */
export function parseNum(v: string): number | null {
  const t = v.trim().replace(",", ".");
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

export function MealChips({ value, onChange }: { value: Meal; onChange: (m: Meal) => void }) {
  return (
    <View className="flex-row gap-2">
      {MEALS.map((m) => {
        const active = m === value;
        return (
          <Pressable
            key={m}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            onPress={() => onChange(m)}
            className="min-h-[40px] flex-1 items-center justify-center rounded-full border"
            style={{ borderColor: active ? COLORS.ember : COLORS.line, backgroundColor: active ? alpha(COLORS.ember, 0.12) : COLORS.surface2 }}
          >
            <Text className="text-sm" style={{ color: active ? COLORS.ember : COLORS.muted }}>{MEAL_LABEL[m]}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

// ---- Day view ----
function Bar({ value, goal, color }: { value: number; goal: number | null; color: string }) {
  const pct = goal ? Math.min(1, value / goal) : 0;
  const over = goal != null && value > goal;
  return (
    <View className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2">
      <View style={{ width: `${pct * 100}%`, height: "100%", backgroundColor: over ? COLORS.rose : color }} />
    </View>
  );
}

function Macro({ label, value, goal, color }: { label: string; value: number; goal: number | null | undefined; color: string }) {
  return (
    <View className="flex-1 gap-1.5">
      <Text className="text-[11px] uppercase tracking-widest text-faint">{label}</Text>
      <Text className="font-mono text-sm text-text">
        {g(value)}
        <Text className="text-faint">{goal ? ` / ${g(goal)} g` : " g"}</Text>
      </Text>
      <Bar value={value} goal={goal ?? null} color={color} />
    </View>
  );
}

export function DaySummary({ day }: { day: FoodDay }) {
  const target = day.target_calories;
  const remaining = day.remaining_calories;
  return (
    <Card className="gap-4">
      <View className="flex-row items-end justify-between">
        <View>
          <Eyebrow>Consumed</Eyebrow>
          <Text className="mt-1 font-mono text-3xl font-bold text-text">{kcal(day.totals.calories)}</Text>
        </View>
        <View className="items-center">
          <Eyebrow>Goal</Eyebrow>
          <Text className="mt-1 font-mono text-xl text-muted">{kcal(target)}</Text>
        </View>
        <View className="items-end">
          <Eyebrow>Remaining</Eyebrow>
          <Text className="mt-1 font-mono text-xl" style={{ color: remaining != null && remaining < 0 ? COLORS.rose : COLORS.go }}>
            {kcal(remaining)}
          </Text>
        </View>
      </View>
      <Bar value={day.totals.calories} goal={target} color={COLORS.ember} />
      {day.workout_adjustment_kcal > 0 ? (
        <Text className="text-xs text-faint">
          Goal {kcal(day.goal?.calories)} + {kcal(day.workout_adjustment_kcal)} kcal from today&apos;s workouts
        </Text>
      ) : day.workout_kcal > 0 ? (
        <Text className="text-xs text-faint">{kcal(day.workout_kcal)} kcal burned in workouts (not added to your goal)</Text>
      ) : null}
      {!day.goal && (
        <Pressable onPress={() => router.push("/food/goals")}>
          <Text className="text-sm text-ember">Set a daily calorie goal ›</Text>
        </Pressable>
      )}
      <View className="flex-row gap-4">
        <Macro label="Protein" value={day.totals.protein_g} goal={day.goal?.protein_g} color={COLORS.sky} />
        <Macro label="Carbs" value={day.totals.carbs_g} goal={day.goal?.carbs_g} color={COLORS.amber} />
        <Macro label="Fat" value={day.totals.fat_g} goal={day.goal?.fat_g} color={COLORS.go} />
      </View>
    </Card>
  );
}

function EntryRow({ entry, units }: { entry: FoodEntry; units: FoodUnits }) {
  const amount = entry.serving_description ?? formatAmount(entry.quantity, entry.unit_type, units);
  const imported = entry.source === "healthkit";
  const dismissed = !!entry.dismissed_at;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${imported ? "Open" : "Edit"} ${entry.name}${dismissed ? " (dismissed)" : ""}`}
      onPress={() => {
        setDraft({ entry });
        router.push({ pathname: "/food/item", params: { entryId: entry.id } });
      }}
      className={`flex-row items-center justify-between border-t border-line py-3 ${dismissed ? "opacity-50" : ""}`}
    >
      <View className="flex-1 pr-3">
        <Text className="text-base text-text" numberOfLines={1}>{entry.name}</Text>
        <View className="mt-1 flex-row flex-wrap items-center gap-2">
          {amount ? <Text className="text-xs text-faint">{amount}</Text> : null}
          {isEstimate(entry.source) && <EstimateBadge confidence={entry.confidence} />}
          {imported && <HealthBadge />}
          {dismissed && <Text className="text-[10px] uppercase tracking-widest text-faint">Dismissed · not counted</Text>}
          {entry.pending && <Text className="text-[10px] uppercase tracking-widest text-amber">Not synced</Text>}
        </View>
      </View>
      <Text className={`font-mono text-base text-muted ${dismissed ? "line-through" : ""}`}>{kcal(entry.calories)}</Text>
    </Pressable>
  );
}

function MealSection({ meal, day, units }: { meal: Meal; day: FoodDay; units: FoodUnits }) {
  const entries = day.entries.filter((e) => e.meal === meal);
  const sub: Totals = day.meals[meal];
  return (
    <Card className="gap-1 py-4">
      <View className="flex-row items-center justify-between pb-2">
        <View>
          <Text className="text-lg font-semibold text-text">{MEAL_LABEL[meal]}</Text>
          <Text className="font-mono text-xs text-faint">
            {kcal(sub.calories)} kcal · P {g(sub.protein_g)} · C {g(sub.carbs_g)} · F {g(sub.fat_g)}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Log ${MEAL_LABEL[meal]}`}
          onPress={() => router.push({ pathname: "/food", params: { date: day.date, meal } })}
          className="min-h-[40px] justify-center rounded-full border border-line bg-surface-2 px-4"
        >
          <Text className="font-medium text-ember">+ Log</Text>
        </Pressable>
      </View>
      {entries.map((e) => <EntryRow key={e.id} entry={e} units={units} />)}
    </Card>
  );
}

export function FoodDaySection({ date }: { date: string }) {
  const { user } = useAuth();
  const units = user?.units_food ?? "metric";
  const day = useFoodDay(date);
  if (day.isLoading) return <Skeleton height={420} />;
  if (day.isError || !day.data) return <ErrorText>Couldn&apos;t load this day&apos;s food. Check your connection.</ErrorText>;
  return (
    <View className="gap-4">
      <DaySummary day={day.data} />
      <HealthFoodPrompt />
      {MEALS.map((m) => <MealSection key={m} meal={m} day={day.data} units={units} />)}
    </View>
  );
}

/** Offer food sync with Apple Health until it's on (onboarding has already happened). */
function HealthFoodPrompt() {
  const food = useFoodHealthSync();
  if (!food.available || food.enabled !== false) return null;
  return (
    <Card className="gap-3">
      <Eyebrow>Apple Health</Eyebrow>
      <Text className="text-sm text-muted">
        Count meals you log in other apps (like MyFitnessPal), and save the food you log here to Health.
      </Text>
      <Button title="Sync food with Health" variant="secondary" loading={food.busy} onPress={() => void food.enable()} />
      {food.error && <ErrorText>{food.error}</ErrorText>}
    </Card>
  );
}

// ---- Food lists ----
export function FoodRow({ item, units, onPress, right }: { item: FoodItem; units: FoodUnits; onPress: () => void; right?: ReactNode }) {
  const serving = item.serving_quantity
    ? `${item.serving_description ?? formatAmount(item.serving_quantity, item.unit_type, units)}`
    : formatBasis(item.basis_quantity, item.unit_type, units);
  const per = item.serving_quantity ? (item.calories ?? 0) * (item.serving_quantity / item.basis_quantity) : item.calories;
  const tag = item.kind === "recent" ? (item.times_logged && item.times_logged > 1 ? `logged ${item.times_logged}×` : "recent") : item.kind === "custom" ? "my food" : null;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={item.name} onPress={onPress} className="flex-row items-center border-b border-line py-3">
      <View className="flex-1 pr-3">
        <Text className="text-base text-text" numberOfLines={2}>{item.name}</Text>
        <Text className="mt-0.5 text-xs text-faint" numberOfLines={1}>
          {[item.brand, serving, tag].filter(Boolean).join(" · ")}
        </Text>
      </View>
      {right ?? <Text className="font-mono text-sm text-muted">{kcal(per)}</Text>}
    </Pressable>
  );
}

export function FoodSearchResults({ q, onPick }: { q: string; onPick: (item: FoodItem) => void }) {
  const { user } = useAuth();
  const units = user?.units_food ?? "metric";
  const res = useFoodSearch(q);
  if (!searchable(q)) return <Text className="py-4 text-sm text-faint">Type at least two letters.</Text>;
  if (res.isLoading) return <ActivityIndicator color={COLORS.muted} className="py-6" />;
  if (res.isError) return <ErrorText>Search needs a connection. Quick Add works offline.</ErrorText>;
  if (!res.data?.length) return <Text className="py-4 text-sm text-faint">No matches. Try another word, or create the food.</Text>;
  return (
    <View style={{ opacity: res.isFetching ? 0.6 : 1 }}>
      {res.data.map((item) => <FoodRow key={`${item.kind}:${item.ref}:${item.name}`} item={item} units={units} onPress={() => onPick(item)} />)}
    </View>
  );
}

export function MealPhoto({ meal, size = 48 }: { meal: SavedMeal; size?: number }) {
  if (!meal.has_photo) return <View className="items-center justify-center rounded-lg bg-surface-2" style={{ width: size, height: size }}><Text className="text-faint">🍱</Text></View>;
  return (
    <Image
      accessibilityIgnoresInvertColors
      source={{ uri: mealPhotoUrl(meal), headers: authHeaders() }}
      style={{ width: size, height: size, borderRadius: 8, backgroundColor: COLORS.surface2 }}
    />
  );
}

// ---- Editable lines (photo review, saved-meal edit) ----
/** One editable line: name, portion (rescales nutrients) and remove. `origin` shows Estimate / Added. */
export function LineEditor({
  line, units, onQty, onRemove, origin = true,
}: { line: ReviewLine; units: FoodUnits; onQty: (q: number) => void; onRemove: () => void; origin?: boolean }) {
  const unit = amountUnit(line.unit_type, units);
  const [text, setText] = useState(String(toDisplayAmount(line.quantity, line.unit_type, units)));
  const n = lineNutrients(line);
  return (
    <View className="gap-2 border-b border-line py-3">
      <View className="flex-row items-start justify-between gap-2">
        <View className="flex-1">
          <Text className="text-base text-text">{line.name}</Text>
          <View className="mt-1 flex-row items-center gap-2">
            {origin && (line.source === "photo_estimate" ? <EstimateBadge confidence={line.confidence} /> : <Text className="text-[10px] uppercase tracking-widest text-faint">Added</Text>)}
            {line.serving_description && line.quantity === line.basis ? <Text className="text-xs text-faint">{line.serving_description}</Text> : null}
          </View>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${line.name}`} onPress={onRemove} className="h-9 w-9 items-center justify-center rounded-full bg-surface-2">
          <Text className="text-muted">✕</Text>
        </Pressable>
      </View>
      <View className="flex-row items-center gap-3">
        <View className="flex-row items-center rounded-xl border border-line bg-surface-2">
          <TextInput
            accessibilityLabel={`${line.name} amount`}
            keyboardType="decimal-pad"
            value={text}
            onChangeText={(t) => {
              setText(t);
              const v = parseNum(t);
              if (v != null && v >= 0) onQty(fromDisplayAmount(v, line.unit_type, units));
            }}
            className="min-h-[44px] w-24 px-3 font-mono text-base text-text"
          />
          <Text className="pr-3 text-sm text-faint">{unit ?? "×"}</Text>
        </View>
        <Text className="flex-1 text-right font-mono text-sm text-muted">
          {kcal(n.calories)} kcal · P {Math.round(n.protein_g ?? 0)} · C {Math.round(n.carbs_g ?? 0)} · F {Math.round(n.fat_g ?? 0)}
        </Text>
      </View>
    </View>
  );
}
