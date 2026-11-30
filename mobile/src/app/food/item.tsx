import { router, useLocalSearchParams } from "expo-router";
import { useMemo, useState } from "react";
import { ScrollView, Text, View } from "react-native";

import { EstimateBadge, HealthBadge, isEstimate, kcal, MealChips, NumberField, parseNum, TextField } from "@/components/food";
import { Button, Card, Choice, ErrorText, Eyebrow } from "@/components/ui";
import { useAuth } from "@/lib/auth";
import { getDraft } from "@/lib/food/draft";
import { describeServing, entryFromItem, mealForTime, scaleNutrients } from "@/lib/food/nutrition";
import { useDeleteFoodEntry, useLogFood, useUpdateFoodEntry } from "@/lib/food/queries";
import type { FoodEntry, FoodItem, Meal, Nutrients } from "@/lib/food/types";
import { MEAL_LABEL, MEALS } from "@/lib/food/types";
import { amountUnit, formatBasis, fromDisplayAmount, toDisplayAmount } from "@/lib/food/units";
import { todayISO } from "@/lib/format";

/** An existing entry as a food whose basis is itself (so edits rescale it). */
function itemFromEntry(e: FoodEntry): FoodItem {
  const qty = e.quantity || 1;
  return {
    ...e,
    kind: "recent",
    ref: e.food_ref ?? `entry:${e.id}`,
    unit_type: e.quantity ? e.unit_type : "count",
    basis_quantity: qty,
    serving_quantity: null,
    serving_description: e.serving_description,
  };
}

function NutrientRow({ n }: { n: Nutrients }) {
  const cell = (label: string, v: number | null | undefined, unit = "g") => (
    <View className="flex-1 items-center">
      <Text className="text-[11px] uppercase tracking-widest text-faint">{label}</Text>
      <Text className="mt-1 font-mono text-base text-text">{v == null ? "—" : `${Math.round(v)}${unit}`}</Text>
    </View>
  );
  return (
    <View className="gap-3">
      <View className="flex-row">
        {cell("Protein", n.protein_g)}
        {cell("Carbs", n.carbs_g)}
        {cell("Fat", n.fat_g)}
      </View>
      <View className="flex-row">
        {cell("Sugar", n.sugar_g)}
        {cell("Fiber", n.fiber_g)}
        {cell("Sodium", n.sodium_mg, "mg")}
      </View>
    </View>
  );
}

export default function FoodItemScreen() {
  const params = useLocalSearchParams<{ date?: string; meal?: string; entryId?: string }>();
  const { user } = useAuth();
  const units = user?.units_food ?? "metric";
  const draft = getDraft();
  const editing = params.entryId && draft.entry?.id === params.entryId ? draft.entry : null;
  const item = useMemo(() => (editing ? itemFromEntry(editing) : (draft.item ?? null)), [editing, draft.item]);

  const date = editing?.local_date ?? params.date ?? todayISO();
  const [meal, setMeal] = useState<Meal>(
    editing?.meal ?? (MEALS.includes(params.meal as Meal) ? (params.meal as Meal) : mealForTime()),
  );
  const servingMode = !!item?.serving_quantity && item.unit_type !== "count";
  const [mode, setMode] = useState<"servings" | "amount">(servingMode ? "servings" : "amount");
  const startAmount = editing ? item!.basis_quantity : (item?.serving_quantity ?? item?.basis_quantity ?? 1);
  const [value, setValue] = useState(() =>
    !item ? "" : mode === "servings" ? "1" : String(toDisplayAmount(startAmount, item.unit_type, units)),
  );
  const [name, setName] = useState(editing?.name ?? "");
  // Apple Health imports are read-only until the user chooses to edit (ASC-86).
  const imported = editing?.source === "healthkit";
  const [unlocked, setUnlocked] = useState(!imported);

  const log = useLogFood();
  const update = useUpdateFoodEntry();
  const remove = useDeleteFoodEntry();

  if (!item) {
    return (
      <View className="flex-1 items-center justify-center bg-ink p-6">
        <ErrorText>Nothing selected.</ErrorText>
        <Button title="Back" variant="secondary" className="mt-4" onPress={() => router.back()} />
      </View>
    );
  }

  const v = parseNum(value);
  const amount =
    v == null || v < 0 ? null : mode === "servings" ? v * (item.serving_quantity ?? 1) : fromDisplayAmount(v, item.unit_type, units);
  const n = amount == null ? null : scaleNutrients(item, item.basis_quantity, amount);
  const unit = amountUnit(item.unit_type, units);

  function switchMode(next: "servings" | "amount") {
    if (next === mode || !item) return;
    if (amount != null) {
      setValue(
        next === "servings"
          ? String(Math.round((amount / (item.serving_quantity ?? 1)) * 100) / 100)
          : String(toDisplayAmount(amount, item.unit_type, units)),
      );
    }
    setMode(next);
  }

  async function save() {
    if (amount == null || !item) return;
    if (editing) {
      await update.mutateAsync({
        entry: editing,
        patch: {
          ...scaleNutrients(item, item.basis_quantity, amount),
          quantity: item.unit_type === "count" && !editing.quantity ? null : amount,
          meal,
          name: name.trim() || editing.name,
        },
      });
      router.back();
      return;
    }
    await log.mutateAsync([entryFromItem(item, amount, meal, date)]);
    router.dismissTo("/health");
  }

  async function del() {
    if (!editing) return;
    await remove.mutateAsync(editing);
    router.back();
  }

  async function setDismissed(dismissed: boolean) {
    if (!editing) return;
    await update.mutateAsync({ entry: editing, patch: { dismissed } });
    router.back();
  }

  const error = log.error ?? update.error ?? remove.error;
  if (editing && !unlocked) {
    const dismissed = !!editing.dismissed_at;
    return (
      <ScrollView className="flex-1 bg-ink" contentContainerClassName="gap-4 px-5 pb-16 pt-3">
        <View className="gap-1">
          <Text className="text-xl font-semibold text-text">{editing.name}</Text>
          <View className="flex-row flex-wrap items-center gap-2">
            <HealthBadge />
            <Text className="text-sm text-faint">{MEAL_LABEL[editing.meal]}</Text>
            {editing.edited_at && <Text className="text-sm text-faint">· Edited</Text>}
          </View>
          {editing.notes ? <Text className="mt-1 text-sm text-muted">{editing.notes}</Text> : null}
        </View>
        <Card className="gap-4">
          <View className="items-center">
            <Eyebrow>Calories</Eyebrow>
            <Text className={`mt-1 font-mono text-4xl font-bold text-text ${dismissed ? "line-through opacity-50" : ""}`}>
              {kcal(editing.calories)}
            </Text>
          </View>
          <NutrientRow n={editing} />
        </Card>
        <Text className="text-sm text-muted">
          {dismissed
            ? "Dismissed: this entry isn't counted in your totals, and later syncs won't bring it back."
            : "Logged in another app. If you also logged this meal here, dismiss this copy so it isn't counted twice."}
        </Text>
        {error && <ErrorText>{error.message}</ErrorText>}
        <Button
          title={dismissed ? "Count it again" : "Dismiss (don't count)"}
          variant={dismissed ? "primary" : "secondary"}
          loading={update.isPending}
          onPress={() => void setDismissed(!dismissed)}
        />
        <Button title="Edit" variant="ghost" onPress={() => setUnlocked(true)} />
      </ScrollView>
    );
  }
  return (
    <ScrollView className="flex-1 bg-ink" contentContainerClassName="gap-4 px-5 pb-16 pt-3" keyboardShouldPersistTaps="handled">
      <View className="gap-1">
        {editing ? (
          <TextField label="Name" value={name} onChange={setName} />
        ) : (
          <Text className="text-xl font-semibold text-text">{item.name}</Text>
        )}
        <View className="flex-row flex-wrap items-center gap-2">
          {item.brand ? <Text className="text-sm text-faint">{item.brand}</Text> : null}
          {!editing && (
            <Text className="text-sm text-faint">
              {kcal(item.calories)} kcal {formatBasis(item.basis_quantity, item.unit_type, units)}
            </Text>
          )}
          {editing && isEstimate(editing.source) && <EstimateBadge confidence={editing.confidence} />}
          {imported && <HealthBadge />}
        </View>
      </View>

      <MealChips value={meal} onChange={setMeal} />

      {servingMode && (
        <View className="flex-row gap-2">
          <Choice label={`Servings (${item.serving_description ?? "1 serving"})`} active={mode === "servings"} onPress={() => switchMode("servings")} />
          <Choice label={unit ?? "Amount"} active={mode === "amount"} onPress={() => switchMode("amount")} />
        </View>
      )}
      <NumberField
        label={mode === "servings" ? "Servings" : item.unit_type === "count" ? "How many" : "Amount"}
        value={value}
        onChange={setValue}
        suffix={mode === "servings" ? "×" : (unit ?? "×")}
      />
      {amount != null && servingMode && (
        <Text className="text-xs text-faint">{describeServing(item, amount) ?? ""}</Text>
      )}

      <Card className="gap-4">
        <View className="items-center">
          <Eyebrow>Calories</Eyebrow>
          <Text className="mt-1 font-mono text-4xl font-bold text-text">{kcal(n?.calories)}</Text>
        </View>
        {n && <NutrientRow n={n} />}
      </Card>

      {error && <ErrorText>{error.message}</ErrorText>}
      <Button
        title={editing ? "Save" : "Log"}
        loading={log.isPending || update.isPending}
        disabled={amount == null || amount <= 0}
        onPress={() => void save()}
      />
      {editing && <Button title="Delete entry" variant="ghost" loading={remove.isPending} onPress={() => void del()} />}
    </ScrollView>
  );
}
