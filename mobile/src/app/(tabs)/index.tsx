import { useState } from "react";
import { View } from "react-native";

import { StreakMeter } from "@/components/bits";
import { DayContextToggle, DayNav, DelayControls, EvaUpdateBanner, ReadinessCheck, RestCard, SessionCard } from "@/components/today";
import { ErrorText, Eyebrow, Screen, Skeleton } from "@/components/ui";
import { todayISO, weekdayLong } from "@/lib/format";
import { useDay, useReadiness, useRoutine } from "@/lib/queries";

export default function TodayScreen() {
  const [date, setDate] = useState(todayISO());
  const day = useDay(date, todayISO());
  const routine = useRoutine();
  const readiness = useReadiness();
  const [dismissed, setDismissed] = useState(false);

  const data = day.data;
  return (
    <Screen>
      {routine.data?.eva_update_pending && <EvaUpdateBanner reason={routine.data.reason} />}
      <DayNav dateIso={date} onChange={setDate} />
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
          <DelayControls data={data} />
          {data.relativity !== "past" && !data.session.is_rest && (
            <DayContextToggle sessionDate={data.session_date} current={data.day_context} />
          )}
        </View>
      )}
    </Screen>
  );
}
