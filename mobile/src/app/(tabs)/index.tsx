import { useState } from "react";
import { View } from "react-native";

import { ActivitySummary, HealthSyncError, HealthWorkoutPrompt } from "@/components/activity";
import { StreakMeter } from "@/components/bits";
import { ScalePrompt } from "@/components/scale";
import { DayContextToggle, DayNav, DelayControls, EvaUpdateBanner, ReadinessCheck, RestCard, SessionCard } from "@/components/today";
import { ErrorText, Eyebrow, Screen, Skeleton } from "@/components/ui";
import { useAuth } from "@/lib/auth";
import { todayISO, weekdayLong } from "@/lib/format";
import { useHealthSyncError } from "@/lib/healthkit/useHealthSyncError";
import { useDay, useReadiness, useRoutine } from "@/lib/queries";

export default function TodayScreen() {
  const [date, setDate] = useState(todayISO());
  const day = useDay(date, todayISO());
  const routine = useRoutine();
  const readiness = useReadiness();
  const [dismissed, setDismissed] = useState(false);
  const { user } = useAuth();
  const healthError = useHealthSyncError();

  const data = day.data;
  return (
    <Screen>
      {routine.data?.eva_update_pending && <EvaUpdateBanner reason={routine.data.reason} />}
      <DayNav dateIso={date} onChange={setDate} />
      <HealthSyncError message={healthError} />
      <ScalePrompt unit={user?.units_weight ?? "kg"} />
      {day.isLoading || !data ? (
        day.isError ? <ErrorText>Couldn't load this day's plan. Check your connection.</ErrorText> : <Skeleton height={320} />
      ) : (
        <View className="gap-4">
          {data.relativity === "today" && !data.session.is_rest && (
            <View className="flex-row items-center justify-between px-1">
              <Eyebrow>Today's plan</Eyebrow>
              <StreakMeter streak={data.streak} />
            </View>
          )}
          {data.relativity === "today" && !data.session.is_rest && !data.readiness_answered && !dismissed && (
            <ReadinessCheck onAnswer={(r) => readiness.mutate(r)} onSkip={() => setDismissed(true)} pending={readiness.isPending} />
          )}
          {data.session.is_rest ? (
            <RestCard
              streak={data.streak}
              dateLabel={weekdayLong(data.session_date)}
              label={data.session.label}
              showStreak={data.relativity === "today"}
            />
          ) : (
            <SessionCard
              session={data.session}
              log={data.log}
              dateLabel={weekdayLong(data.session_date)}
              relativity={data.relativity}
              sessionDate={data.session_date}
            />
          )}
          {data.relativity !== "future" && !data.session.is_rest && !data.log && data.activity && (
            <HealthWorkoutPrompt workouts={data.activity.workouts} sessionDate={data.session_date} />
          )}
          <ActivitySummary
            activity={data.activity}
            stepGoal={user?.step_goal ?? 10000}
            distanceUnit={user?.units_distance ?? "km"}
            credit={data.activity_credit}
            // Unlogged planned days list workouts in the prompt above instead.
            showWorkouts={data.session.is_rest || !!data.log || data.relativity === "future"}
          />
          <DelayControls data={data} />
          {data.relativity !== "past" && !data.session.is_rest && (
            <DayContextToggle sessionDate={data.session_date} current={data.day_context} />
          )}
        </View>
      )}
    </Screen>
  );
}
