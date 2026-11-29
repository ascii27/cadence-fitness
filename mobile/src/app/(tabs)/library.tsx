import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";

import { Dot, Eyebrow, H1, Screen, Skeleton } from "@/components/ui";
import { ExerciseDetail, ExerciseImage } from "@/components/exercises";
import { COLORS } from "@/lib/format";
import { useExercises } from "@/lib/queries";
import type { CatalogExercise } from "@/lib/types";

const CATEGORIES = [
  { key: "push", label: "Push" },
  { key: "pull", label: "Pull & Posterior" },
  { key: "core", label: "Core" },
  { key: "lower", label: "Lower Body" },
  { key: "mobility", label: "Mobility" },
  { key: "conditioning", label: "Conditioning" },
];

export default function LibraryScreen() {
  const catalog = useExercises();
  const [selected, setSelected] = useState<CatalogExercise | null>(null);
  const grouped = useMemo(() => {
    const m = new Map<string, CatalogExercise[]>();
    for (const e of catalog.data ?? []) m.set(e.category, [...(m.get(e.category) ?? []), e]);
    return m;
  }, [catalog.data]);

  return (
    <Screen>
      <H1>Exercise Library</H1>
      <Text className="-mt-2 text-sm text-muted">
        {catalog.data?.length ?? "…"} movements Eva can program. Tap any for instructions and form cues.
      </Text>
      {catalog.isLoading ? (
        <Skeleton height={400} />
      ) : (
        CATEGORIES.filter((c) => grouped.has(c.key)).map((cat) => (
          <View key={cat.key}>
            <Eyebrow className="mb-3">{cat.label}</Eyebrow>
            <View className="flex-row flex-wrap justify-between gap-y-3">
              {(grouped.get(cat.key) ?? []).map((ex) => (
                <Pressable key={ex.slug} onPress={() => setSelected(ex)} className="w-[48.5%] overflow-hidden rounded-card border border-line bg-surface">
                  <View className="items-center bg-ink-2 py-3">
                    <ExerciseImage slug={ex.slug} height={80} />
                  </View>
                  <View className="flex-row items-center justify-between px-3 py-2.5">
                    <View className="flex-1">
                      <Text className="text-sm font-medium text-text" numberOfLines={1}>
                        {ex.name}
                      </Text>
                      <Eyebrow>{ex.difficulty}</Eyebrow>
                    </View>
                    <Dot color={ex.low_impact ? COLORS.go : COLORS.amber} size={8} />
                  </View>
                </Pressable>
              ))}
            </View>
          </View>
        ))
      )}
      <ExerciseDetail exercise={selected} onClose={() => setSelected(null)} />
    </Screen>
  );
}
