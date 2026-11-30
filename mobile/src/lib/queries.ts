/** TanStack Query hooks, ported from the web app (frontend/src/lib/queries.ts). */
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";

import { api, isNetworkError } from "./api";
import { todayISO } from "./format";
import { sendQueuedFood } from "./food/queries";
import { mirrorSessionToHealth } from "./healthkit/sync";
import * as queue from "./offlineQueue";
import type {
  ActivityDay,
  Adherence,
  CatalogExercise,
  DayContext,
  Goals,
  HealthEntry,
  HealthEntryInput,
  LogCreate,
  LogSaveResult,
  MetricsDay,
  OnboardingInput,
  Readiness,
  Routine,
  SessionLog,
  TodayResponse,
  User,
} from "./types";

export function useToday() {
  return useQuery({
    queryKey: ["today"],
    queryFn: () => api.get<TodayResponse>(`/api/sessions/today?date=${todayISO()}`),
  });
}

export function useDay(dateIso: string, todayIso: string) {
  // The current day shares the ["today"] cache key so logging/readiness updates it directly.
  const isToday = dateIso === todayIso;
  return useQuery({
    queryKey: isToday ? ["today"] : ["day", dateIso],
    queryFn: () =>
      api.get<TodayResponse>(isToday ? `/api/sessions/today?date=${todayIso}` : `/api/sessions/day/${dateIso}`),
  });
}

export function useRoutine() {
  return useQuery({ queryKey: ["routine"], queryFn: () => api.get<Routine>("/api/routine/current") });
}

export function useGoals() {
  return useQuery({ queryKey: ["goals"], queryFn: () => api.get<Goals>("/api/goals") });
}

export function useExercises() {
  return useQuery({
    queryKey: ["exercises"],
    queryFn: () => api.get<CatalogExercise[]>("/api/exercises"),
    staleTime: 60 * 60 * 1000,
  });
}

export function useAdherence() {
  return useQuery({ queryKey: ["adherence"], queryFn: () => api.get<Adherence>("/api/adherence") });
}

export function useHistory(sessionType?: string, limit = 200) {
  return useQuery({
    queryKey: ["history", sessionType ?? "all", limit],
    queryFn: () => {
      const params = [`limit=${limit}`];
      if (sessionType) params.push(`session_type=${encodeURIComponent(sessionType)}`);
      return api.get<SessionLog[]>(`/api/sessions?${params.join("&")}`);
    },
  });
}

export function useActivityRange(start: string, end: string) {
  return useQuery({
    queryKey: ["activity", start, end],
    queryFn: () => api.get<ActivityDay[]>(`/api/activity?start=${start}&end=${end}`),
  });
}

export function useHealthMetrics(date: string) {
  return useQuery({
    queryKey: ["health-metrics", date],
    queryFn: () => api.get<MetricsDay>(`/api/health-metrics/${date}`),
  });
}

export function invalidateDays(qc: QueryClient) {
  for (const key of ["today", "day", "history", "adherence"]) qc.invalidateQueries({ queryKey: [key] });
}

export function useReadiness() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (readiness: Readiness) =>
      api.post<TodayResponse>("/api/sessions/readiness", { readiness, session_date: todayISO() }),
    onSuccess: (data) => qc.setQueryData(["today"], data),
  });
}

export function useDayContext() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: { day_context: DayContext; session_date: string }) =>
      api.post<TodayResponse>("/api/sessions/day-context", vars),
    onSuccess: () => invalidateDays(qc),
  });
}

export type LogOutcome = (LogSaveResult & { queued?: false }) | { queued: true };

/**
 * Save a log; offline saves go to the queue. `previous` is the log being
 * edited (if any), so a duration/status change rewrites the Health workout.
 */
export function useLogWorkout() {
  const qc = useQueryClient();
  return useMutation<LogOutcome, Error, { body: LogCreate; previous: SessionLog | null }>({
    mutationFn: async ({ body, previous }) => {
      let result: LogSaveResult;
      try {
        result = await api.post<LogSaveResult>("/api/sessions/log", body);
      } catch (e) {
        if (isNetworkError(e)) {
          await queue.enqueue({ kind: "create", payload: body });
          return { queued: true };
        }
        throw e;
      }
      try {
        await mirrorSessionToHealth(result.log, previous);
      } catch {
        /* Health write is best-effort; the log is saved */
      }
      return result;
    },
    onSuccess: () => invalidateDays(qc),
  });
}

export function useDelay() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: { session_date: string; today: string }) =>
      api.post<TodayResponse>("/api/sessions/delay", vars),
    onSuccess: () => invalidateDays(qc),
  });
}

export function useUndelay() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (delayId: string) => api.delete<TodayResponse>(`/api/sessions/delay/${delayId}`),
    onSuccess: () => invalidateDays(qc),
  });
}

export function useVitals(date: string) {
  return useQuery({
    queryKey: ["vitals", date],
    queryFn: () => api.get<HealthEntry | null>(`/api/vitals/${date}`),
  });
}

export function useRecentVitals(limit = 14) {
  return useQuery({
    queryKey: ["vitals-recent"],
    queryFn: () => api.get<HealthEntry[]>(`/api/vitals?limit=${limit}`),
  });
}

export function useSaveVitals() {
  const qc = useQueryClient();
  return useMutation<HealthEntry | { queued: true }, Error, { date: string; body: HealthEntryInput }>({
    mutationFn: async ({ date, body }) => {
      try {
        return await api.put<HealthEntry>(`/api/vitals/${date}`, body);
      } catch (e) {
        if (isNetworkError(e)) {
          await queue.enqueue({ kind: "vitals", date, payload: body });
          return { queued: true };
        }
        throw e;
      }
    },
    onSuccess: (_d, { date }) => {
      qc.invalidateQueries({ queryKey: ["vitals", date] });
      qc.invalidateQueries({ queryKey: ["vitals-recent"] });
    },
  });
}

export function useAcknowledgeRoutine() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<Routine>("/api/routine/acknowledge"),
    onSuccess: (data) => qc.setQueryData(["routine"], data),
  });
}

export function useRevertRoutine() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<Routine>("/api/routine/revert"),
    onSuccess: (data) => {
      qc.setQueryData(["routine"], data);
      qc.invalidateQueries({ queryKey: ["today"] });
    },
  });
}

export function useSaveGoals() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { goals?: string[]; constraints?: Record<string, unknown> }) =>
      api.patch<Goals>("/api/goals", body),
    onSuccess: (data) => qc.setQueryData(["goals"], data),
  });
}

export type ProfilePatch = Partial<
  Pick<
    User,
    | "display_name" | "units_weight" | "units_distance" | "timezone" | "step_goal" | "units_food"
    | "workout_calories_adjust_target" | "height_cm" | "birth_date" | "sex" | "goal_weight_kg"
  >
>;

export function useUpdateProfile(onUser: (u: User) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: ProfilePatch) =>
      api.patch<User>("/api/me/profile", body),
    onSuccess: (u, body) => {
      onUser(u);
      // The step goal decides which days activity credits.
      if (body.step_goal !== undefined) {
        invalidateDays(qc);
        qc.invalidateQueries({ queryKey: ["activity"] });
      }
      // The workout setting changes each day's calorie target.
      if (body.workout_calories_adjust_target !== undefined) qc.invalidateQueries({ queryKey: ["food-day"] });
    },
  });
}

export function submitOnboarding(body: OnboardingInput): Promise<User> {
  return api.post<User>("/api/me/onboarding", body);
}

/** Send one queued item. Queued log creates are mirrored to Health once they land. */
export async function sendQueued(item: queue.QueuedItem): Promise<void> {
  if (item.kind === "food_create" || item.kind === "food_patch" || item.kind === "food_delete") {
    await sendQueuedFood(item);
    return;
  }
  if (item.kind === "create") {
    const result = await api.post<LogSaveResult>("/api/sessions/log", item.payload);
    try {
      await mirrorSessionToHealth(result.log, null);
    } catch {
      /* best-effort */
    }
  } else if (item.kind === "vitals") {
    await api.put(`/api/vitals/${item.date}`, item.payload);
  } else {
    await api.patch(`/api/sessions/${item.log_id}`, item.payload);
  }
}
