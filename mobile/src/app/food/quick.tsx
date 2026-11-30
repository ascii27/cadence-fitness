import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { ScrollView, Text, View } from "react-native";

import { MealChips, NumberField, parseNum, TextField } from "@/components/food";
import { Button, ErrorText } from "@/components/ui";
import { mealForTime, quickAddEntry } from "@/lib/food/nutrition";
import { useLogFood } from "@/lib/food/queries";
import type { Meal } from "@/lib/food/types";
import { MEALS } from "@/lib/food/types";
import { todayISO } from "@/lib/format";

/** Calories only, with an optional name and macros. Works offline (queued). */
export default function QuickAddScreen() {
  const params = useLocalSearchParams<{ date?: string; meal?: string }>();
  const date = params.date ?? todayISO();
  const [meal, setMeal] = useState<Meal>(MEALS.includes(params.meal as Meal) ? (params.meal as Meal) : mealForTime());
  const [calories, setCalories] = useState("");
  const [name, setName] = useState("");
  const [protein, setProtein] = useState("");
  const [carbs, setCarbs] = useState("");
  const [fat, setFat] = useState("");
  const log = useLogFood();
  const kcal = parseNum(calories);

  async function save() {
    if (kcal == null || kcal < 0) return;
    const res = await log.mutateAsync([
      quickAddEntry({ calories: kcal, name, protein_g: parseNum(protein), carbs_g: parseNum(carbs), fat_g: parseNum(fat) }, meal, date),
    ]);
    if (res) router.dismissTo("/health");
  }

  return (
    <ScrollView className="flex-1 bg-ink" contentContainerClassName="gap-4 px-5 pb-16 pt-3" keyboardShouldPersistTaps="handled">
      <MealChips value={meal} onChange={setMeal} />
      <NumberField label="Calories" value={calories} onChange={setCalories} suffix="kcal" decimal={false} />
      <TextField label="Name (optional)" value={name} onChange={setName} placeholder="Quick add" />
      <View className="flex-row gap-3">
        <NumberField label="Protein" value={protein} onChange={setProtein} suffix="g" />
        <NumberField label="Carbs" value={carbs} onChange={setCarbs} suffix="g" />
        <NumberField label="Fat" value={fat} onChange={setFat} suffix="g" />
      </View>
      <Text className="text-xs text-faint">Macros are optional.</Text>
      {log.isError && <ErrorText>{log.error.message}</ErrorText>}
      <Button title="Log" loading={log.isPending} disabled={kcal == null || kcal < 0} onPress={() => void save()} />
    </ScrollView>
  );
}
