import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";

import { FoodRow, kcal, MealPhoto } from "@/components/food";
import { ErrorText, Skeleton } from "@/components/ui";
import { useAuth } from "@/lib/auth";
import { customToItem, useCustomFoods, useSavedMeals } from "@/lib/food/queries";
import { matchesQuery } from "@/lib/food/review";
import { alpha, COLORS } from "@/lib/format";

type Tab = "meals" | "mine";

/** Saved meals and my foods (ASC-85): search, then open one to view, edit or delete it. */
export default function ManageFoodsScreen() {
  const params = useLocalSearchParams<{ tab?: string }>();
  const [tab, setTab] = useState<Tab>(params.tab === "mine" ? "mine" : "meals");
  const [q, setQ] = useState("");
  const { user } = useAuth();
  const units = user?.units_food ?? "metric";
  const meals = useSavedMeals();
  const custom = useCustomFoods();

  const shownMeals = (meals.data ?? []).filter((m) => matchesQuery(q, m.name, ...m.items.map((i) => i.name)));
  const shownFoods = (custom.data ?? []).filter((f) => matchesQuery(q, f.name, f.brand));
  const query = tab === "meals" ? meals : custom;

  return (
    <ScrollView className="flex-1 bg-ink" contentContainerClassName="gap-4 px-5 pb-16 pt-3" keyboardShouldPersistTaps="handled">
      <View className="flex-row gap-2">
        {([
          { key: "meals", label: `Saved meals${meals.data ? ` (${meals.data.length})` : ""}` },
          { key: "mine", label: `My foods${custom.data ? ` (${custom.data.length})` : ""}` },
        ] as const).map((t) => (
          <Pressable
            key={t.key}
            accessibilityRole="button"
            accessibilityState={{ selected: tab === t.key }}
            onPress={() => setTab(t.key)}
            className="rounded-full px-3 py-1.5"
            style={{ backgroundColor: tab === t.key ? alpha(COLORS.ember, 0.15) : "transparent" }}
          >
            <Text style={{ color: tab === t.key ? COLORS.ember : COLORS.muted }}>{t.label}</Text>
          </Pressable>
        ))}
      </View>
      <TextInput
        accessibilityLabel={tab === "meals" ? "Search saved meals" : "Search my foods"}
        value={q}
        onChangeText={setQ}
        placeholder={tab === "meals" ? "Search saved meals" : "Search my foods"}
        placeholderTextColor={COLORS.faint}
        autoCorrect={false}
        clearButtonMode="while-editing"
        className="min-h-[52px] rounded-xl border border-line bg-surface-2 px-4 text-base text-text"
      />

      {query.isLoading ? (
        <Skeleton height={240} />
      ) : query.isError ? (
        <ErrorText>Couldn&apos;t load. Check your connection.</ErrorText>
      ) : tab === "meals" ? (
        !shownMeals.length ? (
          <Text className="py-4 text-sm text-faint">
            {q.trim() ? "No saved meals match." : "No saved meals yet. After logging a photo meal, choose Save meal."}
          </Text>
        ) : (
          <View>
            {shownMeals.map((m) => (
              <Pressable
                key={m.id}
                accessibilityRole="button"
                accessibilityLabel={`Open ${m.name}`}
                onPress={() => router.push({ pathname: "/food/meal", params: { id: m.id } })}
                className="flex-row items-center gap-3 border-b border-line py-3"
              >
                <MealPhoto meal={m} />
                <View className="flex-1">
                  <Text className="text-base text-text">{m.name}</Text>
                  <Text className="text-xs text-faint" numberOfLines={1}>{m.items.map((i) => i.name).join(", ")}</Text>
                </View>
                <Text className="font-mono text-sm text-muted">{kcal(m.totals.calories)}</Text>
                <Text className="text-ember">›</Text>
              </Pressable>
            ))}
          </View>
        )
      ) : !shownFoods.length ? (
        <Text className="py-4 text-sm text-faint">
          {q.trim() ? "No foods match." : "Foods you create or scan from a label show up here."}
        </Text>
      ) : (
        <View>
          {shownFoods.map((f) => (
            <FoodRow
              key={f.id}
              item={customToItem(f)}
              units={units}
              onPress={() => router.push({ pathname: "/food/custom", params: { id: f.id } })}
            />
          ))}
        </View>
      )}
    </ScrollView>
  );
}
