import NetInfo from "@react-native-community/netinfo";
import { useQueryClient } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Image, Pressable, ScrollView, Text, TextInput, View } from "react-native";

import { EstimateBadge, FoodSearchResults, kcal, MealChips, parseNum, TextField } from "@/components/food";
import { Button, Card, ErrorText, Eyebrow } from "@/components/ui";
import { ApiError, NetworkError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { setDraft } from "@/lib/food/draft";
import { newId } from "@/lib/food/ids";
import { mealForTime } from "@/lib/food/nutrition";
import { deleteLocal, downscale, PermissionDenied, pickPhoto } from "@/lib/food/photo";
import { createSavedMeal, estimateFood, invalidateFood, logEntries, uploadMealPhoto } from "@/lib/food/queries";
import {
  entriesFromLines,
  finishPhotoMeal,
  lineFromItem,
  lineNutrients,
  linesFromEstimate,
  removeLine,
  reviewTotals,
  setQuantity,
  type ReviewLine,
} from "@/lib/food/review";
import type { FoodEntryInput, Meal, MealEstimate } from "@/lib/food/types";
import { MEALS } from "@/lib/food/types";
import { amountUnit, fromDisplayAmount, toDisplayAmount } from "@/lib/food/units";
import { alpha, COLORS, todayISO } from "@/lib/format";
import type { FoodUnits } from "@/lib/types";

type Phase =
  | { kind: "working"; message: string }
  | { kind: "error"; message: string }
  | { kind: "review" }
  | { kind: "save"; entries: FoodEntryInput[]; queued: boolean };

function errorMessage(e: unknown): string {
  if (e instanceof PermissionDenied) return e.message;
  if (e instanceof ApiError) return e.message;
  // Keep the underlying reason visible: "check your connection" alone hid a
  // client-side upload bug once.
  const why = e instanceof Error && e.message ? ` (${e.message})` : "";
  if (e instanceof NetworkError) return `Couldn't reach the server. Check your connection and try again.${why}`;
  return `Couldn't get an estimate.${why}`;
}

function LineEditor({ line, units, onQty, onRemove }: { line: ReviewLine; units: FoodUnits; onQty: (q: number) => void; onRemove: () => void }) {
  const unit = amountUnit(line.unit_type, units);
  const [text, setText] = useState(String(toDisplayAmount(line.quantity, line.unit_type, units)));
  const n = lineNutrients(line);
  return (
    <View className="gap-2 border-b border-line py-3">
      <View className="flex-row items-start justify-between gap-2">
        <View className="flex-1">
          <Text className="text-base text-text">{line.name}</Text>
          <View className="mt-1 flex-row items-center gap-2">
            {line.source === "photo_estimate" ? <EstimateBadge confidence={line.confidence} /> : <Text className="text-[10px] uppercase tracking-widest text-faint">Added</Text>}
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

/**
 * Photo entry. Meal mode: estimate → review editable lines → log → "save as a
 * meal?" (the photo is uploaded only on yes). Label mode: read → confirm as a
 * custom food. The photo stays on the phone only until the flow ends.
 */
export default function PhotoScreen() {
  const params = useLocalSearchParams<{ mode?: string; source?: string; date?: string; meal?: string }>();
  const mode = params.mode === "label" ? "label" : "meal";
  const date = params.date ?? todayISO();
  const { user } = useAuth();
  const units = user?.units_food ?? "metric";
  const qc = useQueryClient();
  const [meal, setMeal] = useState<Meal>(MEALS.includes(params.meal as Meal) ? (params.meal as Meal) : mealForTime());
  const [phase, setPhase] = useState<Phase>({ kind: "working", message: "Opening camera…" });
  const [estimate, setEstimate] = useState<MealEstimate | null>(null);
  const [lines, setLines] = useState<ReviewLine[]>([]);
  const [photo, setPhoto] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState("");
  const [mealName, setMealName] = useState("");
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const photoRef = useRef<string | null>(null);
  const started = useRef(false);
  const mealIdRef = useRef(newId("meal"));

  // Leaving the screen any other way still drops the local photo.
  useEffect(() => () => {
    if (photoRef.current) deleteLocal(photoRef.current);
  }, []);

  async function run(source: "camera" | "library") {
    try {
      const net = await NetInfo.fetch();
      if (net.isConnected === false || net.isInternetReachable === false) {
        setPhase({ kind: "error", message: "Photo estimates need a connection. You can log by search or Quick Add offline." });
        return;
      }
      setPhase({ kind: "working", message: source === "camera" ? "Opening camera…" : "Opening photos…" });
      const asset = await pickPhoto(source);
      if (!asset) {
        router.back();
        return;
      }
      setPhase({ kind: "working", message: mode === "label" ? "Reading the label…" : "Estimating your meal…" });
      const small = await downscale(asset);
      if (small !== asset.uri) deleteLocal(asset.uri);
      photoRef.current = small;
      setPhoto(small);
      if (mode === "label") {
        const label = await estimateFood(small, "label");
        deleteLocal(small); // label photos are never kept
        photoRef.current = null;
        setDraft({ label });
        router.replace({ pathname: "/food/custom", params: { from: "label", date, meal } });
        return;
      }
      const est = await estimateFood(small, "meal");
      setEstimate(est);
      setLines(linesFromEstimate(est));
      setMealName(est.items.slice(0, 2).map((i) => i.name.replace(/\s*\(.*\)$/, "")).join(" & "));
      setPhase({ kind: "review" });
    } catch (e) {
      setPhase({ kind: "error", message: errorMessage(e) });
    }
  }

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void run(params.source === "library" ? "library" : "camera");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function logMeal() {
    setBusy(true);
    try {
      const entries = entriesFromLines(lines, meal, date);
      const res = await logEntries(qc, entries);
      if (res.saved) invalidateFood(qc, date);
      setPhase({ kind: "save", entries, queued: res.queued > 0 });
    } catch (e) {
      setSaveError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function finish(save: boolean) {
    if (phase.kind !== "save") return;
    setBusy(true);
    setSaveError(null);
    try {
      await finishPhotoMeal(
        save ? { save: true, name: mealName, mealId: mealIdRef.current } : { save: false },
        phase.entries,
        photoRef.current,
        { createMeal: createSavedMeal, uploadPhoto: uploadMealPhoto, deleteLocal },
      );
      photoRef.current = null;
      if (save) qc.invalidateQueries({ queryKey: ["food-meals"] });
      router.dismissTo("/health");
    } catch (e) {
      setSaveError(e instanceof ApiError ? e.message : "Couldn't save the meal. Check your connection and try again, or choose No thanks.");
    } finally {
      setBusy(false);
    }
  }

  if (phase.kind === "working") {
    return (
      <View className="flex-1 items-center justify-center gap-4 bg-ink p-6">
        <ActivityIndicator color={COLORS.ember} size="large" />
        <Text className="text-muted">{phase.message}</Text>
      </View>
    );
  }
  if (phase.kind === "error") {
    return (
      <View className="flex-1 justify-center gap-4 bg-ink p-6">
        <ErrorText>{phase.message}</ErrorText>
        <Button title="Try again" variant="secondary" onPress={() => void run(params.source === "library" ? "library" : "camera")} />
        <Button title="Back" variant="ghost" onPress={() => router.back()} />
      </View>
    );
  }

  if (phase.kind === "save") {
    return (
      <ScrollView className="flex-1 bg-ink" contentContainerClassName="gap-4 px-5 pb-16 pt-6" keyboardShouldPersistTaps="handled">
        <Text className="text-xl font-semibold text-text">
          {phase.queued ? "Saved on your phone — it will sync when you're online." : "Logged."}
        </Text>
        <Card className="gap-3">
          <Text className="text-base text-text">Save it as a meal for fast logging next time?</Text>
          <Text className="text-sm text-faint">
            Saved meals keep this photo so you can spot them. If you don&apos;t save, the photo is deleted now.
          </Text>
          {photo && <Image source={{ uri: photo }} style={{ width: "100%", height: 180, borderRadius: 12 }} />}
          <TextField label="Meal name" value={mealName} onChange={setMealName} />
        </Card>
        {saveError && <ErrorText>{saveError}</ErrorText>}
        <Button title="Save meal" loading={busy} disabled={!mealName.trim()} onPress={() => void finish(true)} />
        <Button title="No thanks" variant="secondary" disabled={busy} onPress={() => void finish(false)} />
      </ScrollView>
    );
  }

  const totals = reviewTotals(lines);
  return (
    <ScrollView className="flex-1 bg-ink" contentContainerClassName="gap-4 px-5 pb-16 pt-3" keyboardShouldPersistTaps="handled">
      <View className="flex-row gap-3">
        {photo && <Image source={{ uri: photo }} style={{ width: 96, height: 96, borderRadius: 12 }} />}
        <View className="flex-1 justify-center rounded-xl p-3" style={{ backgroundColor: alpha(COLORS.sky, 0.1) }}>
          <Eyebrow color={COLORS.sky}>Estimate</Eyebrow>
          <Text className="mt-1 text-sm text-muted">These are guesses from the photo. Check each portion before logging.</Text>
        </View>
      </View>
      {estimate?.reference_suggestion ? (
        <Text className="text-xs text-amber">Tip: {estimate.reference_suggestion}</Text>
      ) : null}
      {estimate?.notes ? <Text className="text-xs text-faint">{estimate.notes}</Text> : null}

      <MealChips value={meal} onChange={setMeal} />

      <Card className="py-2">
        {lines.length === 0 && <Text className="py-4 text-sm text-faint">No items. Add what you ate below.</Text>}
        {lines.map((l) => (
          <LineEditor
            key={l.key}
            line={l}
            units={units}
            onQty={(qty) => setLines((ls) => setQuantity(ls, l.key, qty))}
            onRemove={() => setLines((ls) => removeLine(ls, l.key))}
          />
        ))}
        <View className="flex-row justify-between pt-3">
          <Text className="text-sm text-muted">Total</Text>
          <Text className="font-mono text-base text-text">{kcal(totals.calories)} kcal</Text>
        </View>
      </Card>

      {adding ? (
        <Card className="gap-2">
          <TextInput
            autoFocus
            accessibilityLabel="Search a missed item"
            value={q}
            onChangeText={setQ}
            placeholder="Search a missed item"
            placeholderTextColor={COLORS.faint}
            className="min-h-[48px] rounded-xl border border-line bg-surface-2 px-4 text-base text-text"
          />
          {q.trim() ? (
            <FoodSearchResults
              q={q}
              onPick={(item) => {
                setLines((ls) => [...ls, lineFromItem(item)]);
                setQ("");
                setAdding(false);
              }}
            />
          ) : null}
        </Card>
      ) : (
        <Button title="+ Add a missed item" variant="secondary" onPress={() => setAdding(true)} />
      )}

      {saveError && <ErrorText>{saveError}</ErrorText>}
      {estimate && (
        <Text className="text-center text-xs text-faint">
          {estimate.estimates_used_today} of {estimate.daily_limit} photo estimates used today
        </Text>
      )}
      <Button title="Log meal" loading={busy} disabled={!lines.some((l) => l.quantity > 0)} onPress={() => void logMeal()} />
    </ScrollView>
  );
}
