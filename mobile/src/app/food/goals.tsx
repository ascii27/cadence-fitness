import { router } from "expo-router";
import { useMemo, useState } from "react";
import { ScrollView, Text, View } from "react-native";

import { NumberField, parseNum, TextField } from "@/components/food";
import { Button, Card, Choice, ErrorText, Eyebrow, Skeleton } from "@/components/ui";
import { useAuth } from "@/lib/auth";
import { ACTIVITY_LABEL, ageFrom, goalGrams, splitError, suggestTarget, type ActivityLevel } from "@/lib/food/nutrition";
import { useNutritionGoals, useSaveNutritionGoals } from "@/lib/food/queries";
import type { NutritionGoal } from "@/lib/food/types";
import { isoOf } from "@/lib/format";
import { available as healthAvailable, characteristics } from "@/lib/healthkit/native";
import { useRecentVitals, useUpdateProfile } from "@/lib/queries";
import { displayToKg, kgToDisplay } from "@/lib/units";

const CM_PER_IN = 2.54;
const s = (v: number | null | undefined) => (v == null ? "" : String(v));

/**
 * Daily calorie goal plus a PFC split (protein, fat, carbs as percents of
 * calories adding up to 100), with a suggestion from body info the user can
 * accept or override. Cadence owns these: the Eva wallboard reads them to build
 * its meal plans (ASC-89).
 */
export default function FoodGoalsScreen() {
  const goals = useNutritionGoals();
  const vitals = useRecentVitals(30);
  if (goals.isLoading || vitals.isLoading) return <View className="flex-1 bg-ink p-5"><Skeleton height={400} /></View>;
  const latestKg = vitals.data?.find((e) => e.weight_kg != null)?.weight_kg ?? null;
  return <GoalsForm current={goals.data?.current ?? null} latestKg={latestKg} />;
}

function GoalsForm({ current, latestKg }: { current: NutritionGoal | null; latestKg: number | null }) {
  const { user, setUser } = useAuth();
  const save = useSaveNutritionGoals();
  const profile = useUpdateProfile(setUser);
  const wUnit = user?.units_weight ?? "kg";
  const imperial = wUnit === "lb";

  const [calories, setCalories] = useState(s(current?.calories));
  const [protein, setProtein] = useState(s(current?.protein_pct));
  const [fat, setFat] = useState(s(current?.fat_pct));
  const [carbs, setCarbs] = useState(s(current?.carbs_pct));

  // Body info for the suggestion: saved profile, plus the latest weigh-in from vitals.
  const [weight, setWeight] = useState(latestKg != null ? String(kgToDisplay(latestKg, wUnit)) : "");
  const [height, setHeight] = useState(user?.height_cm ? String(imperial ? Math.round(user.height_cm / CM_PER_IN) : Math.round(user.height_cm)) : "");
  const [birth, setBirth] = useState(user?.birth_date ?? "");
  const [sex, setSex] = useState<"female" | "male" | null>(user?.sex ?? null);
  const [goalWeight, setGoalWeight] = useState(user?.goal_weight_kg ? String(kgToDisplay(user.goal_weight_kg, wUnit)) : "");
  const [activity, setActivity] = useState<ActivityLevel>("light");
  const [hkMsg, setHkMsg] = useState<string | null>(null);

  const body = useMemo(() => {
    const w = parseNum(weight);
    const h = parseNum(height);
    const validBirth = /^\d{4}-\d{2}-\d{2}$/.test(birth);
    if (w == null || h == null || !validBirth || !sex) return null;
    const gw = parseNum(goalWeight);
    return {
      weightKg: displayToKg(w, wUnit),
      heightCm: imperial ? h * CM_PER_IN : h,
      ageYears: ageFrom(birth),
      sex,
      activity,
      goalWeightKg: gw == null ? null : displayToKg(gw, wUnit),
    };
  }, [weight, height, birth, sex, goalWeight, activity, wUnit, imperial]);
  const suggestion = body ? suggestTarget(body) : null;

  async function fillFromHealth() {
    setHkMsg(null);
    try {
      const c = await characteristics();
      if (c.heightCm) setHeight(String(imperial ? Math.round(c.heightCm / CM_PER_IN) : Math.round(c.heightCm)));
      if (c.birthDate) setBirth(isoOf(new Date(c.birthDate)));
      if (c.sex === 1) setSex("female");
      else if (c.sex === 2) setSex("male");
      if (!c.heightCm && !c.birthDate && !c.sex) setHkMsg("Apple Health had nothing to share (check its permissions).");
    } catch {
      setHkMsg("Couldn't read Apple Health.");
    }
  }

  async function applySuggestion() {
    if (!suggestion || !body) return;
    setCalories(String(suggestion.calories));
    setProtein(String(suggestion.split.protein_pct));
    setFat(String(suggestion.split.fat_pct));
    setCarbs(String(suggestion.split.carbs_pct));
    // Keep the body info for next time.
    profile.mutate({
      height_cm: Math.round(body.heightCm * 10) / 10,
      birth_date: birth,
      sex: body.sex,
      goal_weight_kg: body.goalWeightKg,
    });
  }

  async function saveGoals() {
    await save.mutateAsync({
      calories: parseNum(calories) == null ? null : Math.round(parseNum(calories)!),
      protein_pct: parseNum(protein),
      fat_pct: parseNum(fat),
      carbs_pct: parseNum(carbs),
    });
    router.back();
  }

  const cal = parseNum(calories);
  const [p, f, c] = [parseNum(protein), parseNum(fat), parseNum(carbs)];
  const splitMsg = splitError(p, f, c);
  const grams = splitMsg ? null : goalGrams({ calories: cal, protein_pct: p, fat_pct: f, carbs_pct: c });
  return (
    <ScrollView className="flex-1 bg-ink" contentContainerClassName="gap-4 px-5 pb-16 pt-3" keyboardShouldPersistTaps="handled">
      <Card className="gap-4">
        <Eyebrow>Daily targets</Eyebrow>
        <NumberField label="Calories" value={calories} onChange={setCalories} suffix="kcal" decimal={false} />
        <Text className="text-sm text-muted">PFC split, as a percent of calories</Text>
        <View className="flex-row gap-3">
          <NumberField label="Protein" value={protein} onChange={setProtein} suffix="%" decimal={false} />
          <NumberField label="Fat" value={fat} onChange={setFat} suffix="%" decimal={false} />
          <NumberField label="Carbs" value={carbs} onChange={setCarbs} suffix="%" decimal={false} />
        </View>
        {splitMsg ? (
          <Text className="text-xs text-rose">{splitMsg}</Text>
        ) : grams ? (
          <Text className="font-mono text-xs text-faint">
            ≈ P {grams.protein_g} g · F {grams.fat_g} g · C {grams.carbs_g} g a day
          </Text>
        ) : null}
        <Text className="text-xs text-faint">
          New targets apply from today; past days keep the goal they had. Eva&apos;s meal plans on the wallboard use these.
        </Text>
        {save.isError && <ErrorText>{save.error.message}</ErrorText>}
        <Button
          title="Save targets"
          loading={save.isPending}
          disabled={(cal != null && (cal < 500 || cal > 10000)) || splitMsg != null}
          onPress={() => void saveGoals()}
        />
      </Card>

      <Card className="gap-4">
        <Eyebrow>Suggested target</Eyebrow>
        <Text className="text-sm text-muted">
          From your body info (Mifflin-St Jeor) and activity, with about a 0.5 kg/week deficit if your goal weight is lower. A starting point, not a prescription.
        </Text>
        {healthAvailable() && <Button title="Fill from Apple Health" variant="secondary" onPress={() => void fillFromHealth()} />}
        {hkMsg && <Text className="text-xs text-faint">{hkMsg}</Text>}
        <View className="flex-row gap-3">
          <NumberField label="Weight" value={weight} onChange={setWeight} suffix={wUnit} />
          <NumberField label="Goal weight" value={goalWeight} onChange={setGoalWeight} suffix={wUnit} />
        </View>
        <View className="flex-row gap-3">
          <NumberField label="Height" value={height} onChange={setHeight} suffix={imperial ? "in" : "cm"} />
          <View className="flex-1">
            <TextField label="Birth date" value={birth} onChange={setBirth} placeholder="YYYY-MM-DD" />
          </View>
        </View>
        <View className="flex-row gap-2">
          <Choice label="Female" active={sex === "female"} onPress={() => setSex("female")} />
          <Choice label="Male" active={sex === "male"} onPress={() => setSex("male")} />
        </View>
        <View className="flex-row flex-wrap gap-2">
          {(Object.keys(ACTIVITY_LABEL) as ActivityLevel[]).map((a) => (
            <Choice key={a} label={ACTIVITY_LABEL[a]} active={activity === a} onPress={() => setActivity(a)} className="min-w-[45%]" />
          ))}
        </View>
        {suggestion ? (
          <View className="gap-2">
            <Text className="font-mono text-2xl font-bold text-text">{suggestion.calories.toLocaleString()} kcal</Text>
            <Text className="text-xs text-faint">
              BMR {suggestion.bmr} · maintenance {suggestion.maintenance}
              {suggestion.adjustment ? ` · ${suggestion.adjustment > 0 ? "+" : ""}${suggestion.adjustment} for your goal` : ""}
            </Text>
            <Text className="text-xs text-faint">
              Protein {suggestion.split.protein_pct}% · Fat {suggestion.split.fat_pct}% · Carbs {suggestion.split.carbs_pct}%
              {` (${suggestion.protein_g} / ${suggestion.fat_g} / ${suggestion.carbs_g} g)`}
            </Text>
            <Button title="Use these numbers" variant="secondary" onPress={() => void applySuggestion()} />
          </View>
        ) : (
          <Text className="text-xs text-faint">Fill in weight, height, birth date and sex to see a suggestion.</Text>
        )}
      </Card>
    </ScrollView>
  );
}
