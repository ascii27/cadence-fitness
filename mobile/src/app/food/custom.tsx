import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { ScrollView, Text, View } from "react-native";

import { NumberField, parseNum, TextField } from "@/components/food";
import { Button, Card, Choice, ErrorText, Eyebrow } from "@/components/ui";
import { useAuth } from "@/lib/auth";
import { getDraft, setDraft } from "@/lib/food/draft";
import { customFoodFromForm, labelToCustomFood, type CustomBasis } from "@/lib/food/nutrition";
import { customToItem, useCreateCustomFood } from "@/lib/food/queries";
import type { CustomFoodInput } from "@/lib/food/types";
import { fromDisplayAmount, toDisplayAmount } from "@/lib/food/units";
import { alpha, COLORS } from "@/lib/format";

const BASIS_LABEL: Record<CustomBasis, string> = { serving: "Per serving", "100g": "Per 100 g", "100ml": "Per 100 ml" };

function initialFrom(label: CustomFoodInput | null) {
  const s = (v: number | null | undefined) => (v == null ? "" : String(v));
  if (!label) return { name: "", brand: "", basis: "serving" as CustomBasis, desc: "", grams: "", n: {} as Record<string, string> };
  const basis: CustomBasis = label.unit_type === "volume" && label.basis_quantity === 100 && !label.serving_quantity
    ? "100ml"
    : label.unit_type === "mass" && label.basis_quantity === 100 && !label.serving_quantity
      ? "100g"
      : "serving";
  return {
    name: label.name, brand: label.brand ?? "", basis, desc: label.serving_description ?? "",
    grams: label.serving_quantity ? String(label.serving_quantity) : "",
    n: {
      calories: s(label.calories), protein_g: s(label.protein_g), carbs_g: s(label.carbs_g), fat_g: s(label.fat_g),
      sugar_g: s(label.sugar_g), fiber_g: s(label.fiber_g), sodium_mg: s(label.sodium_mg),
    },
  };
}

/** Create a custom food by hand, or confirm one read from a nutrition label. */
export default function CustomFoodScreen() {
  const params = useLocalSearchParams<{ date?: string; meal?: string; from?: string }>();
  const { user } = useAuth();
  const units = user?.units_food ?? "metric";
  const label = params.from === "label" ? (getDraft().label ?? null) : null;
  const [init] = useState(() => initialFrom(label ? labelToCustomFood(label) : null));
  const [name, setName] = useState(init.name);
  const [brand, setBrand] = useState(init.brand);
  const [basis, setBasis] = useState<CustomBasis>(init.basis);
  const [desc, setDesc] = useState(init.desc);
  const [weight, setWeight] = useState(init.grams ? String(toDisplayAmount(Number(init.grams), "mass", units)) : "");
  const [n, setN] = useState<Record<string, string>>(init.n);
  const create = useCreateCustomFood();
  const set = (k: string) => (v: string) => setN((p) => ({ ...p, [k]: v }));
  const calories = parseNum(n.calories ?? "");
  const weightUnit = units === "imperial" ? "oz" : "g";

  async function save() {
    if (!name.trim() || calories == null) return;
    const w = parseNum(weight);
    const body = customFoodFromForm({
      name, brand, basis, servingDescription: desc, servingGrams: w == null ? null : fromDisplayAmount(w, "mass", units),
      calories, protein_g: parseNum(n.protein_g ?? ""), carbs_g: parseNum(n.carbs_g ?? ""), fat_g: parseNum(n.fat_g ?? ""),
      sugar_g: parseNum(n.sugar_g ?? ""), fiber_g: parseNum(n.fiber_g ?? ""), sodium_mg: parseNum(n.sodium_mg ?? ""),
      source: label ? "label_scan" : "manual",
    });
    const food = await create.mutateAsync(body);
    // Straight on to choosing an amount and logging it.
    setDraft({ item: customToItem(food) });
    router.replace({ pathname: "/food/item", params: { date: params.date ?? "", meal: params.meal ?? "" } });
  }

  return (
    <ScrollView className="flex-1 bg-ink" contentContainerClassName="gap-4 px-5 pb-16 pt-3" keyboardShouldPersistTaps="handled">
      {label && (
        <Card className="gap-1" style={{ borderColor: alpha(COLORS.sky, 0.5) }}>
          <Eyebrow color={COLORS.sky}>Read from the label</Eyebrow>
          <Text className="text-sm text-muted">
            Check every number against the package before saving.
            {label.confidence < 0.6 ? " The label was hard to read." : ""}
          </Text>
        </Card>
      )}
      <TextField label="Name" value={name} onChange={setName} placeholder="e.g. Protein bar" />
      <TextField label="Brand (optional)" value={brand} onChange={setBrand} />

      <Eyebrow>Nutrition is</Eyebrow>
      <View className="flex-row gap-2">
        {(Object.keys(BASIS_LABEL) as CustomBasis[]).map((b) => (
          <Choice key={b} label={BASIS_LABEL[b]} active={basis === b} onPress={() => setBasis(b)} />
        ))}
      </View>
      {basis === "serving" ? (
        <View className="flex-row gap-3">
          <View className="flex-[2]">
            <TextField label="Serving" value={desc} onChange={setDesc} placeholder="1 bar" />
          </View>
          <NumberField label="Weight (optional)" value={weight} onChange={setWeight} suffix={weightUnit} />
        </View>
      ) : (
        <TextField label="Typical serving (optional)" value={desc} onChange={setDesc} placeholder="1 bag (45 g)" />
      )}

      <NumberField label="Calories" value={n.calories ?? ""} onChange={set("calories")} suffix="kcal" />
      <View className="flex-row gap-3">
        <NumberField label="Protein" value={n.protein_g ?? ""} onChange={set("protein_g")} suffix="g" />
        <NumberField label="Carbs" value={n.carbs_g ?? ""} onChange={set("carbs_g")} suffix="g" />
        <NumberField label="Fat" value={n.fat_g ?? ""} onChange={set("fat_g")} suffix="g" />
      </View>
      <View className="flex-row gap-3">
        <NumberField label="Sugar" value={n.sugar_g ?? ""} onChange={set("sugar_g")} suffix="g" />
        <NumberField label="Fiber" value={n.fiber_g ?? ""} onChange={set("fiber_g")} suffix="g" />
        <NumberField label="Sodium" value={n.sodium_mg ?? ""} onChange={set("sodium_mg")} suffix="mg" />
      </View>
      {label?.salt_g != null && (
        <Text className="text-xs text-faint">Label salt {label.salt_g} g → sodium {Math.round(label.salt_g * 393.4)} mg.</Text>
      )}
      {create.isError && <ErrorText>{create.error.message}</ErrorText>}
      <Button title="Save food" loading={create.isPending} disabled={!name.trim() || calories == null} onPress={() => void save()} />
    </ScrollView>
  );
}
