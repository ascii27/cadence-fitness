import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import { CuffCard } from "@/components/cuff";
import { FoodDaySection } from "@/components/food";
import { HealthReadings } from "@/components/healthReadings";
import { ScalePrompt } from "@/components/scale";
import { Choice, Eyebrow, H1, Screen, Skeleton } from "@/components/ui";
import { RecentVitals, VitalsForm } from "@/components/vitals";
import { useAuth } from "@/lib/auth";
import { useCuffStatus } from "@/lib/cuff/useCuff";
import { isoAddDays, relativeDayWord, shortDate, todayISO } from "@/lib/format";
import { useVitals } from "@/lib/queries";

export default function HealthScreen() {
  const { user } = useAuth();
  const unit = user?.units_weight ?? "kg";
  const today = todayISO();
  const [date, setDate] = useState(today);
  const [section, setSection] = useState<"vitals" | "food">("vitals");
  const day = useVitals(date);
  const cuff = useCuffStatus();
  // Readings are always for now, but Stop and an unsaved result stay in reach.
  const showCuff = (section === "vitals" && date === today) || cuff.phase !== "idle" || !!cuff.result;
  const arrow = "h-11 w-11 items-center justify-center rounded-xl border border-line bg-surface-2";

  return (
    <Screen>
      <View className="flex-row items-center justify-between">
        <View>
          <Eyebrow>{section === "food" ? "Food log" : "Daily vitals"}</Eyebrow>
          <H1 className="mt-1">Health</H1>
        </View>
        <View className="flex-row items-center gap-1">
          <Pressable accessibilityLabel="previous day" onPress={() => setDate((d) => isoAddDays(d, -1))} className={arrow}>
            <Text className="text-muted">‹</Text>
          </Pressable>
          <Text className="min-w-[92px] text-center font-mono text-sm text-muted">
            {relativeDayWord(date)} <Text className="text-faint">{shortDate(date)}</Text>
          </Text>
          <Pressable
            accessibilityLabel="next day"
            disabled={date >= today}
            onPress={() => setDate((d) => isoAddDays(d, 1))}
            className={`${arrow} ${date >= today ? "opacity-30" : ""}`}
          >
            <Text className="text-muted">›</Text>
          </Pressable>
        </View>
      </View>

      <View className="flex-row gap-2">
        {(["vitals", "food"] as const).map((s) => (
          <Choice key={s} label={s === "vitals" ? "Vitals" : "Food"} active={section === s} onPress={() => setSection(s)} />
        ))}
      </View>

      <ScalePrompt unit={unit} />
      {showCuff && <CuffCard />}

      {section === "food" ? (
        <FoodDaySection date={date} />
      ) : (
        <>
          {day.isLoading ? <Skeleton height={380} /> : <VitalsForm key={`${date}-${unit}`} date={date} existing={day.data ?? null} unit={unit} />}
          <HealthReadings date={date} />
          <RecentVitals activeDate={date} onSelect={setDate} unit={unit} />
        </>
      )}
    </Screen>
  );
}
