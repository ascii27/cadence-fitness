/** Exercise visuals, list rows and the how-to sheet. */
import { useMemo, useState } from "react";
import { Modal, Pressable, ScrollView, Text, View } from "react-native";
import { SvgXml } from "react-native-svg";

import { EXERCISE_SVGS } from "@/assets/exerciseSvgs";
import { alpha, COLORS, titleCase } from "@/lib/format";
import { useExercises } from "@/lib/queries";
import type { CatalogExercise, Exercise } from "@/lib/types";

export function ExerciseImage({ slug, height = 96 }: { slug: string; height?: number }) {
  const xml = EXERCISE_SVGS[slug];
  if (!xml) return <View style={{ height }} />;
  return <SvgXml xml={xml} height={height} width={(height * 240) / 180} />;
}

const UNIT_LABEL: Record<string, string> = {
  reps: "Reps",
  seconds: "Timed",
  reps_per_side: "Reps / side",
  seconds_per_side: "Timed / side",
};

function Badge({ label, accent }: { label: string; accent?: string }) {
  return (
    <View
      className="rounded-full border px-2.5 py-1"
      style={{
        borderColor: accent ? alpha(accent, 0.4) : COLORS.line,
        backgroundColor: accent ? alpha(accent, 0.1) : COLORS.surface2,
      }}
    >
      <Text className="text-xs" style={{ color: accent ?? COLORS.muted }}>
        {label}
      </Text>
    </View>
  );
}

export function ExerciseDetail({ exercise, onClose }: { exercise: CatalogExercise | null; onClose: () => void }) {
  return (
    <Modal visible={exercise != null} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      {exercise && (
        <ScrollView className="flex-1 bg-surface" contentContainerClassName="p-6 pb-16 gap-4">
          <View className="flex-row items-start justify-between">
            <View className="flex-1">
              <Text className="text-[11px] uppercase tracking-widest text-faint">{titleCase(exercise.category)}</Text>
              <Text className="mt-1 text-2xl font-bold text-text">{exercise.name}</Text>
            </View>
            <Pressable accessibilityLabel="Close" onPress={onClose} className="h-9 w-9 items-center justify-center rounded-full border border-line">
              <Text className="text-faint">✕</Text>
            </Pressable>
          </View>
          <View className="items-center rounded-2xl border border-line bg-ink-2 py-4">
            <ExerciseImage slug={exercise.slug} height={160} />
          </View>
          <View className="flex-row flex-wrap gap-2">
            <Badge label={titleCase(exercise.difficulty)} />
            <Badge label={UNIT_LABEL[exercise.unit] ?? titleCase(exercise.unit)} />
            <Badge label={exercise.equipment === "none" ? "No equipment" : titleCase(exercise.equipment)} />
            {exercise.low_impact ? <Badge label="Low impact" accent={COLORS.go} /> : <Badge label="Higher impact" accent={COLORS.amber} />}
          </View>
          <View className="flex-row flex-wrap gap-1.5">
            {exercise.target.map((t) => (
              <Text key={t} className="rounded-full bg-surface-2 px-2.5 py-1 text-xs text-muted">
                {titleCase(t)}
              </Text>
            ))}
          </View>
          <Text className="mt-2 text-[11px] uppercase tracking-widest text-faint">How to</Text>
          {exercise.instructions.map((step, i) => (
            <View key={i} className="flex-row gap-3">
              <View className="h-6 w-6 items-center justify-center rounded-full" style={{ backgroundColor: alpha(COLORS.ember, 0.15) }}>
                <Text className="font-mono text-xs text-ember">{i + 1}</Text>
              </View>
              <Text className="flex-1 text-sm text-text">{step}</Text>
            </View>
          ))}
          <Text className="mt-2 text-[11px] uppercase tracking-widest text-faint">Form cues</Text>
          {exercise.cues.map((c, i) => (
            <Text key={i} className="text-sm text-muted">
              <Text className="text-ember">· </Text>
              {c}
            </Text>
          ))}
        </ScrollView>
      )}
    </Modal>
  );
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Resolve a routine exercise to its catalog entry by slug, or by normalized name. */
export function resolveExercise(catalog: CatalogExercise[], ex: Exercise): CatalogExercise | undefined {
  const bySlug = new Map(catalog.map((e) => [e.slug, e]));
  if (ex.slug && bySlug.has(ex.slug)) return bySlug.get(ex.slug);
  const byNorm = new Map<string, CatalogExercise>();
  for (const e of catalog) {
    byNorm.set(norm(e.slug), e);
    byNorm.set(norm(e.name), e);
  }
  const k = norm(ex.name);
  return byNorm.get(k) ?? byNorm.get(k.replace(/s$/, ""));
}

export function ExerciseList({ exercises }: { exercises: Exercise[] }) {
  const catalog = useExercises();
  const [selected, setSelected] = useState<CatalogExercise | null>(null);
  const rows = useMemo(
    () => exercises.map((ex) => ({ ex, detail: resolveExercise(catalog.data ?? [], ex) })),
    [exercises, catalog.data],
  );
  if (exercises.length === 0) return null;
  return (
    <View className="border-y border-line">
      {rows.map(({ ex, detail }, i) => {
        const sub = ex.note ?? (ex.reps ? `${ex.reps} reps` : "");
        return (
          <Pressable
            key={i}
            disabled={!detail}
            onPress={() => detail && setSelected(detail)}
            className={`flex-row items-center justify-between py-3 ${i > 0 ? "border-t border-line" : ""}`}
          >
            <View className="flex-1 flex-row items-center gap-3">
              {detail ? (
                <View className="h-10 w-12 items-center justify-center rounded-md bg-ink-2">
                  <ExerciseImage slug={detail.slug} height={36} />
                </View>
              ) : (
                <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: COLORS.ember }} />
              )}
              <View className="flex-1">
                <Text className="font-medium text-text" numberOfLines={1}>
                  {ex.name}
                </Text>
                {sub ? (
                  <Text className="text-sm text-faint" numberOfLines={1}>
                    {sub}
                  </Text>
                ) : null}
              </View>
            </View>
            {detail ? <Text className="text-[11px] uppercase tracking-widest text-faint">How-to ›</Text> : null}
          </Pressable>
        );
      })}
      <ExerciseDetail exercise={selected} onClose={() => setSelected(null)} />
    </View>
  );
}
