import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Alert, Image, ScrollView, Text, TextInput, View } from "react-native";

import { FoodSearchResults, kcal, LineEditor, TextField } from "@/components/food";
import { Button, Card, ErrorText, Eyebrow, Skeleton } from "@/components/ui";
import { ApiError, authHeaders } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { deleteLocal, downscale, PermissionDenied, pickPhoto } from "@/lib/food/photo";
import {
  mealPhotoUrl,
  useDeleteSavedMeal,
  useRemoveMealPhoto,
  useReplaceMealPhoto,
  useSavedMeals,
  useUpdateSavedMeal,
} from "@/lib/food/queries";
import {
  lineFromItem,
  linesFromSavedMeal,
  removeLine,
  reviewTotals,
  savedItemsFromLines,
  setQuantity,
  type ReviewLine,
} from "@/lib/food/review";
import type { SavedMeal } from "@/lib/food/types";
import { COLORS } from "@/lib/format";

function message(e: unknown, fallback: string): string {
  if (e instanceof PermissionDenied || e instanceof ApiError) return e.message;
  return `${fallback} Check your connection and try again.`;
}

/** View and edit one saved meal (ASC-85): photo, name, items and portions; or delete it. */
export default function SavedMealScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const meals = useSavedMeals();
  const meal = meals.data?.find((m) => m.id === id);
  if (meals.isLoading) return <View className="flex-1 bg-ink p-5"><Skeleton height={320} /></View>;
  if (!meal) {
    return (
      <View className="flex-1 justify-center gap-4 bg-ink p-6">
        <ErrorText>{meals.isError ? "Couldn't load. Check your connection." : "This meal was deleted."}</ErrorText>
        <Button title="Back" variant="secondary" onPress={() => router.back()} />
      </View>
    );
  }
  return <MealEditor key={meal.id} meal={meal} />;
}

function MealEditor({ meal }: { meal: SavedMeal }) {
  const { user } = useAuth();
  const units = user?.units_food ?? "metric";
  const [name, setName] = useState(meal.name);
  const [lines, setLines] = useState<ReviewLine[]>(() => linesFromSavedMeal(meal));
  const [dirty, setDirty] = useState(false);
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const update = useUpdateSavedMeal();
  const replace = useReplaceMealPhoto();
  const removePhoto = useRemoveMealPhoto();
  const del = useDeleteSavedMeal();

  const edit = (fn: (ls: ReviewLine[]) => ReviewLine[]) => {
    setLines(fn);
    setDirty(true);
  };
  const totals = reviewTotals(lines);
  const canSave = dirty && !!name.trim() && lines.some((l) => l.quantity > 0);

  async function save() {
    setError(null);
    try {
      await update.mutateAsync({ id: meal.id, name: name.trim(), items: savedItemsFromLines(lines) });
      setDirty(false);
      router.back();
    } catch (e) {
      setError(message(e, "Couldn't save the meal."));
    }
  }

  async function newPhoto(source: "camera" | "library") {
    setError(null);
    setPhotoBusy(true);
    let small: string | null = null;
    try {
      const asset = await pickPhoto(source);
      if (!asset) return;
      small = await downscale(asset);
      if (small !== asset.uri) deleteLocal(asset.uri);
      await replace.mutateAsync({ id: meal.id, uri: small });
    } catch (e) {
      setError(message(e, "Couldn't upload the photo."));
    } finally {
      if (small) deleteLocal(small);
      setPhotoBusy(false);
    }
  }

  function confirmRemovePhoto() {
    Alert.alert("Remove photo?", "The photo is deleted from the Cadence server. The meal stays.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Remove",
        style: "destructive",
        onPress: () => {
          setError(null);
          removePhoto.mutate(meal.id, { onError: (e) => setError(message(e, "Couldn't remove the photo.")) });
        },
      },
    ]);
  }

  function confirmDelete() {
    Alert.alert(
      `Delete “${meal.name}”?`,
      `${meal.has_photo ? "Its photo is deleted from the Cadence server too. " : ""}Food you already logged from this meal stays in your log.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => {
            setError(null);
            del.mutate(meal.id, {
              onSuccess: () => router.back(),
              onError: (e) => setError(message(e, "Couldn't delete the meal.")),
            });
          },
        },
      ],
    );
  }

  return (
    <ScrollView className="flex-1 bg-ink" contentContainerClassName="gap-4 px-5 pb-16 pt-3" keyboardShouldPersistTaps="handled">
      <Card className="gap-3">
        {meal.has_photo ? (
          <Image
            accessibilityLabel={`Photo of ${meal.name}`}
            source={{ uri: mealPhotoUrl(meal), headers: authHeaders() }}
            style={{ width: "100%", height: 200, borderRadius: 12, backgroundColor: COLORS.surface2 }}
          />
        ) : (
          <Text className="text-sm text-faint">No photo.</Text>
        )}
        <View className="flex-row gap-2">
          <Button className="flex-1" title="Take photo" variant="secondary" disabled={photoBusy} onPress={() => void newPhoto("camera")} />
          <Button className="flex-1" title="Choose photo" variant="secondary" disabled={photoBusy} onPress={() => void newPhoto("library")} />
        </View>
        {(photoBusy || removePhoto.isPending) && <Text className="text-xs text-faint">Updating photo…</Text>}
        {meal.has_photo && (
          <Button title="Remove photo" variant="ghost" disabled={photoBusy || removePhoto.isPending} onPress={confirmRemovePhoto} />
        )}
      </Card>

      <TextField
        label="Meal name"
        value={name}
        onChange={(v) => {
          setName(v);
          setDirty(true);
        }}
      />

      <Eyebrow>Items</Eyebrow>
      <Card className="py-2">
        {lines.length === 0 && <Text className="py-4 text-sm text-faint">No items. Add one below, or delete the meal.</Text>}
        {lines.map((l) => (
          <LineEditor
            key={l.key}
            line={l}
            units={units}
            origin={false}
            onQty={(qty) => edit((ls) => setQuantity(ls, l.key, qty))}
            onRemove={() => edit((ls) => removeLine(ls, l.key))}
          />
        ))}
        <View className="flex-row justify-between pt-3">
          <Text className="text-sm text-muted">Total</Text>
          <Text className="font-mono text-base text-text">
            {kcal(totals.calories)} kcal · P {Math.round(totals.protein_g)} · C {Math.round(totals.carbs_g)} · F {Math.round(totals.fat_g)}
          </Text>
        </View>
      </Card>

      {adding ? (
        <Card className="gap-2">
          <TextInput
            autoFocus
            accessibilityLabel="Search a food to add"
            value={q}
            onChangeText={setQ}
            placeholder="Search a food to add"
            placeholderTextColor={COLORS.faint}
            className="min-h-[48px] rounded-xl border border-line bg-surface-2 px-4 text-base text-text"
          />
          {q.trim() ? (
            <FoodSearchResults
              q={q}
              onPick={(item) => {
                edit((ls) => [...ls, lineFromItem(item)]);
                setQ("");
                setAdding(false);
              }}
            />
          ) : null}
        </Card>
      ) : (
        <Button title="+ Add an item" variant="secondary" onPress={() => setAdding(true)} />
      )}

      <Text className="text-xs text-faint">Changes apply the next time you log this meal. Food you already logged from it doesn&apos;t change.</Text>
      {error && <ErrorText>{error}</ErrorText>}
      <Button title="Save changes" loading={update.isPending} disabled={!canSave} onPress={() => void save()} />
      <Button title="Delete meal" variant="ghost" loading={del.isPending} onPress={confirmDelete} />
    </ScrollView>
  );
}
