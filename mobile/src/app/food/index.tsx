import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";

import { FoodRow, FoodSearchResults, kcal, MealChips, MealPhoto } from "@/components/food";
import { ErrorText, Eyebrow, Skeleton } from "@/components/ui";
import { useAuth } from "@/lib/auth";
import { setDraft } from "@/lib/food/draft";
import { setSwap } from "@/lib/food/swap";
import { entriesFromSavedMeal, mealForTime } from "@/lib/food/nutrition";
import { customToItem, useCustomFoods, useLogFood, useRecentFoods, useSavedMeals } from "@/lib/food/queries";
import type { FoodItem, Meal, SavedMeal } from "@/lib/food/types";
import { MEAL_LABEL, MEALS } from "@/lib/food/types";
import { alpha, COLORS, todayISO } from "@/lib/format";

type Tab = "recent" | "frequent" | "meals" | "mine";
const TABS: { key: Tab; label: string }[] = [
  { key: "recent", label: "Recent" },
  { key: "frequent", label: "Frequent" },
  { key: "meals", label: "Meals" },
  { key: "mine", label: "My foods" },
];

function Action({ label, icon, onPress }: { label: string; icon: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      className="min-h-[72px] flex-1 items-center justify-center gap-1 rounded-xl border border-line bg-surface-2"
    >
      <Text className="text-xl">{icon}</Text>
      <Text className="text-xs text-muted">{label}</Text>
    </Pressable>
  );
}

export default function AddFoodScreen() {
  // `planned`: swapping a planned meal from the wallboard (ASC-89) — what's logged here records it.
  const params = useLocalSearchParams<{ date?: string; meal?: string; planned?: string; plannedName?: string }>();
  const date = params.date ?? todayISO();
  const [meal, setMeal] = useState<Meal>(MEALS.includes(params.meal as Meal) ? (params.meal as Meal) : mealForTime());
  const swapSlot = params.planned && MEALS.includes(params.meal as Meal) ? (params.meal as Meal) : null;
  useEffect(() => {
    if (!params.planned || !swapSlot) return;
    setSwap({ date, meal: swapSlot, plannedMealId: params.planned });
    return () => setSwap(null);
  }, [date, swapSlot, params.planned]);
  const [q, setQ] = useState("");
  const [tab, setTab] = useState<Tab>("recent");
  const { user } = useAuth();
  const units = user?.units_food ?? "metric";
  const recent = useRecentFoods();
  const meals = useSavedMeals();
  const custom = useCustomFoods();
  const log = useLogFood();

  const pick = (item: FoodItem) => {
    setDraft({ item });
    router.push({ pathname: "/food/item", params: { date, meal } });
  };
  const go = (pathname: "/food/quick" | "/food/custom" | "/food/photo", extra: Record<string, string> = {}) =>
    router.push({ pathname, params: { date, meal, ...extra } });

  async function logSavedMeal(m: SavedMeal) {
    await log.mutateAsync(entriesFromSavedMeal(m, meal, date));
    router.dismissTo("/health");
  }

  const list = (items: FoodItem[] | undefined, empty: string) =>
    !items?.length ? (
      <Text className="py-4 text-sm text-faint">{empty}</Text>
    ) : (
      items.map((item) => <FoodRow key={`${item.ref}:${item.name}:${item.basis_quantity}`} item={item} units={units} onPress={() => pick(item)} />)
    );

  return (
    <ScrollView className="flex-1 bg-ink" contentContainerClassName="gap-4 px-5 pb-16 pt-3" keyboardShouldPersistTaps="handled">
      {swapSlot && (
        <View className="rounded-xl border border-line bg-surface-2 px-4 py-3">
          <Text className="text-sm text-text">Swapping {params.plannedName ?? "the planned meal"}</Text>
          <Text className="text-xs text-faint">
            {meal === swapSlot ? "What you log now replaces it in your log." : `Pick ${MEAL_LABEL[swapSlot]} to count this as the swap.`}
          </Text>
        </View>
      )}
      <MealChips value={meal} onChange={setMeal} />
      <TextInput
        accessibilityLabel="Search foods"
        value={q}
        onChangeText={setQ}
        placeholder="Search foods (English or 日本語)"
        placeholderTextColor={COLORS.faint}
        autoCorrect={false}
        clearButtonMode="while-editing"
        className="min-h-[52px] rounded-xl border border-line bg-surface-2 px-4 text-base text-text"
      />

      {q.trim() ? (
        <FoodSearchResults q={q} onPick={pick} />
      ) : (
        <>
          <View className="flex-row gap-2">
            <Action label="Photo" icon="📷" onPress={() => go("/food/photo", { mode: "meal", source: "camera" })} />
            <Action label="Library" icon="🖼️" onPress={() => go("/food/photo", { mode: "meal", source: "library" })} />
            <Action label="Label" icon="🏷️" onPress={() => go("/food/photo", { mode: "label", source: "camera" })} />
          </View>
          <View className="flex-row gap-2">
            <Action label="Quick add" icon="⚡" onPress={() => go("/food/quick")} />
            <Action label="Create food" icon="＋" onPress={() => go("/food/custom")} />
          </View>

          <View className="flex-row gap-2">
            {TABS.map((t) => (
              <Pressable
                key={t.key}
                onPress={() => setTab(t.key)}
                className="rounded-full px-3 py-1.5"
                style={{ backgroundColor: tab === t.key ? alpha(COLORS.ember, 0.15) : "transparent" }}
              >
                <Text style={{ color: tab === t.key ? COLORS.ember : COLORS.muted }}>{t.label}</Text>
              </Pressable>
            ))}
          </View>

          <View>
            {tab === "recent" && (recent.isLoading ? <Skeleton height={200} /> : list(recent.data?.recent, "Foods you log show up here."))}
            {tab === "frequent" && (recent.isLoading ? <Skeleton height={200} /> : list(recent.data?.frequent, "Foods you log often show up here."))}
            {tab === "mine" && (custom.isLoading ? <Skeleton height={200} /> : list(custom.data?.map(customToItem), "Foods you create or scan from a label show up here."))}
            {tab === "meals" &&
              (meals.isLoading ? (
                <Skeleton height={200} />
              ) : !meals.data?.length ? (
                <Text className="py-4 text-sm text-faint">Log a meal from a photo and save it to re-log it in one tap.</Text>
              ) : (
                meals.data.map((m) => (
                  <Pressable
                    key={m.id}
                    accessibilityRole="button"
                    accessibilityLabel={`Log ${m.name}`}
                    disabled={log.isPending}
                    onPress={() => void logSavedMeal(m)}
                    className="flex-row items-center gap-3 border-b border-line py-3"
                  >
                    <MealPhoto meal={m} />
                    <View className="flex-1">
                      <Text className="text-base text-text">{m.name}</Text>
                      <Text className="text-xs text-faint" numberOfLines={1}>{m.items.map((i) => i.name).join(", ")}</Text>
                    </View>
                    <Text className="font-mono text-sm text-muted">{kcal(m.totals.calories)}</Text>
                  </Pressable>
                ))
              ))}
            {(tab === "meals" ? !!meals.data?.length : tab === "mine" ? !!custom.data?.length : false) && (
              <Pressable
                accessibilityRole="button"
                onPress={() => router.push({ pathname: "/food/manage", params: { tab } })}
                className="min-h-[44px] justify-center pt-2"
              >
                <Text className="text-sm text-ember">{tab === "meals" ? "Edit or delete saved meals ›" : "Edit or delete my foods ›"}</Text>
              </Pressable>
            )}
            {(recent.isError || meals.isError || custom.isError) && <ErrorText>Couldn&apos;t load. Check your connection.</ErrorText>}
            {log.isError && <ErrorText>{log.error.message}</ErrorText>}
          </View>
          <Eyebrow className="text-center">Logging for {date === todayISO() ? "today" : date}</Eyebrow>
        </>
      )}
    </ScrollView>
  );
}
