/**
 * Food log data (ASC-62): TanStack Query reads, and writes that fall back to the
 * persisted offline queue (same queue as logs and vitals). Entries carry a
 * client id, so a replayed create never duplicates. Offline writes also update
 * the cached day right away, marked `pending`.
 */
import { File } from "expo-file-system";
import { keepPreviousData, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";

import { ApiError, api, isNetworkError } from "../api";
import { API_URL } from "../config";
import { mirrorFoodToHealth, removeFoodFromHealth } from "../healthkit/sync";
import * as queue from "../offlineQueue";
import { sumNutrients, tagSwap } from "./nutrition";
import { getSwap } from "./swap";
import type {
  CustomFood,
  CustomFoodInput,
  FoodDay,
  FoodEntry,
  FoodEntryInput,
  FoodEntryPatch,
  FoodItem,
  FoodPlan,
  LabelEstimate,
  MealEstimate,
  NutritionGoal,
  RecentFoods,
  SavedMeal,
  SavedMealItem,
} from "./types";
import { MEALS } from "./types";

export const dayKey = (date: string) => ["food-day", date] as const;

export function useFoodDay(date: string) {
  return useQuery({ queryKey: dayKey(date), queryFn: () => api.get<FoodDay>(`/api/food/day?date=${date}`) });
}

export function useNutritionGoals() {
  return useQuery({
    queryKey: ["food-goals"],
    queryFn: () => api.get<{ current: NutritionGoal | null; history: NutritionGoal[] }>("/api/food/goals"),
  });
}

/** The day's planned meals from the Eva wallboard (ASC-89). The server never fails
 * this for a board outage: `status` says whether a plan could be read. */
export function useFoodPlan(date: string) {
  return useQuery({
    queryKey: ["food-plan", date],
    queryFn: () => api.get<FoodPlan>(`/api/food/plan?date=${date}`),
    staleTime: 5 * 60_000,
  });
}

export function useRecentFoods() {
  return useQuery({ queryKey: ["food-recent"], queryFn: () => api.get<RecentFoods>("/api/food/recent") });
}

const CJK = /[぀-ヿ㐀-鿿]/;

export function searchable(q: string): boolean {
  const t = q.trim();
  return t.length >= 2 || (t.length === 1 && CJK.test(t));
}

export function useFoodSearch(q: string) {
  const term = q.trim();
  return useQuery({
    queryKey: ["food-search", term],
    queryFn: () => api.get<FoodItem[]>(`/api/food/search?q=${encodeURIComponent(term)}`),
    enabled: searchable(term),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });
}

export function useSavedMeals() {
  return useQuery({ queryKey: ["food-meals"], queryFn: () => api.get<SavedMeal[]>("/api/food/meals") });
}

export function useCustomFoods() {
  return useQuery({ queryKey: ["food-custom"], queryFn: () => api.get<CustomFood[]>("/api/food/custom") });
}

// ---- Optimistic day updates (offline) ----
function recompute(day: FoodDay, entries: FoodEntry[]): FoodDay {
  // Dismissed entries stay listed but never count (same as the server).
  const counted = entries.filter((e) => !e.dismissed_at);
  const totals = sumNutrients(counted);
  const meals = Object.fromEntries(MEALS.map((m) => [m, sumNutrients(counted.filter((e) => e.meal === m))])) as FoodDay["meals"];
  const remaining = day.target_calories == null ? null : Math.round(day.target_calories - totals.calories);
  return { ...day, entries, totals, meals, remaining_calories: remaining };
}

export function localEntry(input: FoodEntryInput): FoodEntry {
  const now = new Date().toISOString();
  return {
    protein_g: null, carbs_g: null, fat_g: null, sugar_g: null, fiber_g: null, sodium_mg: null,
    ...input,
    quantity: input.quantity ?? null,
    serving_description: input.serving_description ?? null,
    confidence: input.confidence ?? null,
    food_ref: input.food_ref ?? null,
    external_id: input.external_id ?? null,
    notes: input.notes ?? null,
    logged_at: input.logged_at ?? now,
    created_at: now,
    updated_at: now,
    deleted_at: null,
    pending: true,
  };
}

function editDay(qc: QueryClient, date: string, fn: (entries: FoodEntry[]) => FoodEntry[]) {
  qc.setQueryData<FoodDay>(dayKey(date), (day) => (day ? recompute(day, fn(day.entries)) : day));
}

export function invalidateFood(qc: QueryClient, date?: string) {
  qc.invalidateQueries({ queryKey: date ? dayKey(date) : ["food-day"] });
  qc.invalidateQueries({ queryKey: ["food-recent"] });
  qc.invalidateQueries({ queryKey: ["food-search"] });
}

export interface LogResult {
  saved: number;
  queued: number;
}

/** Save one or more entries; whatever can't reach the server is queued, in order.
 * During a swap from a planned meal, entries for that day and slot record it. */
export async function logEntries(qc: QueryClient, input: FoodEntryInput[]): Promise<LogResult> {
  const entries = tagSwap(input, getSwap());
  let saved = 0;
  let offline = false;
  for (const e of entries) {
    if (!offline) {
      try {
        const entry = await api.post<FoodEntry>("/api/food/entries", e);
        saved += 1;
        void mirrorFoodToHealth(entry);
        continue;
      } catch (err) {
        if (!isNetworkError(err)) throw err;
        offline = true;
      }
    }
    await queue.enqueue({ kind: "food_create", payload: e });
    editDay(qc, e.local_date, (list) => [...list, localEntry(e)]);
  }
  return { saved, queued: entries.length - saved };
}

export function useLogFood() {
  const qc = useQueryClient();
  return useMutation<LogResult, Error, FoodEntryInput[]>({
    mutationFn: (entries) => logEntries(qc, entries),
    onSuccess: (res, entries) => {
      if (res.saved) for (const d of new Set(entries.map((e) => e.local_date))) invalidateFood(qc, d);
    },
  });
}

export function useUpdateFoodEntry() {
  const qc = useQueryClient();
  return useMutation<{ queued: boolean }, Error, { entry: FoodEntry; patch: FoodEntryPatch }>({
    mutationFn: async ({ entry, patch }) => {
      try {
        const saved = await api.patch<FoodEntry>(`/api/food/entries/${entry.id}`, patch);
        void mirrorFoodToHealth(saved);
        return { queued: false };
      } catch (e) {
        if (!isNetworkError(e)) throw e;
        await queue.enqueue({ kind: "food_patch", entry_id: entry.id, payload: patch });
        const moved = patch.local_date && patch.local_date !== entry.local_date;
        const { dismissed, ...fields } = patch;
        const updated = {
          ...entry,
          ...fields,
          ...(dismissed === undefined ? {} : { dismissed_at: dismissed ? new Date().toISOString() : null }),
          pending: true,
        } as FoodEntry;
        if (moved) {
          editDay(qc, entry.local_date, (list) => list.filter((x) => x.id !== entry.id));
          editDay(qc, patch.local_date!, (list) => [...list, updated]);
        } else {
          editDay(qc, entry.local_date, (list) => list.map((x) => (x.id === entry.id ? updated : x)));
        }
        return { queued: true };
      }
    },
    onSuccess: (res, { entry, patch }) => {
      if (!res.queued) {
        invalidateFood(qc, entry.local_date);
        if (patch.local_date) invalidateFood(qc, patch.local_date);
      }
    },
  });
}

export function useDeleteFoodEntry() {
  const qc = useQueryClient();
  return useMutation<{ queued: boolean }, Error, FoodEntry>({
    mutationFn: async (entry) => {
      try {
        await api.delete(`/api/food/entries/${entry.id}`);
        void removeFoodFromHealth(entry.id);
        return { queued: false };
      } catch (e) {
        if (!isNetworkError(e)) throw e;
        await queue.enqueue({ kind: "food_delete", entry_id: entry.id });
        editDay(qc, entry.local_date, (list) => list.filter((x) => x.id !== entry.id));
        return { queued: true };
      }
    },
    onSuccess: (res, entry) => {
      if (!res.queued) invalidateFood(qc, entry.local_date);
    },
  });
}

/**
 * Replay one queued food write, then mirror it to Apple Health (offline entries
 * reach Health once they sync). Gone-or-invalid (404/409/422) can never
 * succeed: drop it.
 */
export async function sendQueuedFood(
  item: Extract<queue.QueuedItem, { kind: "food_create" | "food_patch" | "food_delete" }>,
): Promise<void> {
  try {
    if (item.kind === "food_create") await mirrorFoodToHealth(await api.post<FoodEntry>("/api/food/entries", item.payload));
    else if (item.kind === "food_patch") {
      await mirrorFoodToHealth(await api.patch<FoodEntry>(`/api/food/entries/${item.entry_id}`, item.payload));
    } else {
      await api.delete(`/api/food/entries/${item.entry_id}`);
      await removeFoodFromHealth(item.entry_id);
    }
  } catch (e) {
    if (e instanceof ApiError && [404, 409, 422].includes(e.status)) return;
    throw e;
  }
}

// ---- Goals, custom foods, saved meals ----
export function useSaveNutritionGoals() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: Partial<NutritionGoal>) => api.put<{ current: NutritionGoal | null }>("/api/food/goals", body),
    onSuccess: (data) => {
      qc.setQueryData(["food-goals"], data);
      qc.invalidateQueries({ queryKey: ["food-day"] });
    },
  });
}

export function useCreateCustomFood() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CustomFoodInput) => api.post<CustomFood>("/api/food/custom", body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["food-custom"] });
      qc.invalidateQueries({ queryKey: ["food-search"] });
    },
  });
}

export function customToItem(f: CustomFood): FoodItem {
  return { ...f, kind: "custom", ref: `custom:${f.id}` };
}

export function createSavedMeal(body: { id: string; name: string; items: SavedMealItem[] }) {
  return api.post<SavedMeal>("/api/food/meals", body);
}

function photoPart(uri: string): Blob {
  // SDK 58's global fetch is expo/fetch, which rejects React Native's
  // { uri, name, type } file parts ("Unsupported FormDataPart implementation")
  // before anything is sent. An expo-file-system File is Blob-like and works.
  return new File(uri);
}

export function uploadMealPhoto(mealId: string, uri: string) {
  const form = new FormData();
  form.append("photo", photoPart(uri));
  return api.upload<SavedMeal>(`/api/food/meals/${mealId}/photo`, form);
}

/** The photo URL changes when the meal does, so a replaced photo isn't served from the image cache. */
export function mealPhotoUrl(meal: Pick<SavedMeal, "id" | "updated_at">): string {
  return `${API_URL}/api/food/meals/${meal.id}/photo?v=${encodeURIComponent(meal.updated_at ?? "")}`;
}

// ---- Managing saved meals and custom foods (ASC-85). These need a connection. ----
function putMeal(qc: QueryClient, meal: SavedMeal) {
  qc.setQueryData<SavedMeal[]>(["food-meals"], (list) => list?.map((m) => (m.id === meal.id ? meal : m)));
}

export function useUpdateSavedMeal() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; name?: string; items?: SavedMealItem[] }) =>
      api.patch<SavedMeal>(`/api/food/meals/${id}`, body),
    onSuccess: (meal) => putMeal(qc, meal),
  });
}

export function useReplaceMealPhoto() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, uri }: { id: string; uri: string }) => uploadMealPhoto(id, uri),
    onSuccess: (meal) => putMeal(qc, meal),
  });
}

export function useRemoveMealPhoto() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete<SavedMeal>(`/api/food/meals/${id}/photo`),
    onSuccess: (meal) => putMeal(qc, meal),
  });
}

/** Deletes the meal and its photo on the server. Entries logged from it stay. */
export function useDeleteSavedMeal() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/api/food/meals/${id}`),
    onSuccess: (_res, id) => {
      qc.setQueryData<SavedMeal[]>(["food-meals"], (list) => list?.filter((m) => m.id !== id));
      qc.invalidateQueries({ queryKey: ["food-meals"] });
    },
  });
}

function invalidateCustom(qc: QueryClient) {
  qc.invalidateQueries({ queryKey: ["food-custom"] });
  qc.invalidateQueries({ queryKey: ["food-search"] });
}

export function useUpdateCustomFood() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: CustomFoodInput }) => api.patch<CustomFood>(`/api/food/custom/${id}`, body),
    onSuccess: () => invalidateCustom(qc),
  });
}

/** Past entries are copies, so they keep their numbers. */
export function useDeleteCustomFood() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/api/food/custom/${id}`),
    onSuccess: (_res, id) => {
      qc.setQueryData<CustomFood[]>(["food-custom"], (list) => list?.filter((f) => f.id !== id));
      invalidateCustom(qc);
    },
  });
}

export function estimateFood(uri: string, mode: "meal"): Promise<MealEstimate>;
export function estimateFood(uri: string, mode: "label"): Promise<LabelEstimate>;
export function estimateFood(uri: string, mode: "meal" | "label") {
  const form = new FormData();
  form.append("mode", mode);
  form.append("image", photoPart(uri));
  return api.upload<MealEstimate | LabelEstimate>("/api/food/estimate", form);
}
