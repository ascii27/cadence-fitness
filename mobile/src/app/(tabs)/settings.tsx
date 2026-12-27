import Constants from "expo-constants";
import { Link } from "expo-router";
import * as Updates from "expo-updates";
import { useCallback, useEffect, useState } from "react";
import { Pressable, Switch, Text, View } from "react-native";
import { useQueryClient } from "@tanstack/react-query";

import { ScaleCard, ScalePrompt } from "@/components/scale";
import { Button, Card, Choice, ErrorText, Eyebrow, H1, Screen } from "@/components/ui";
import { useAuth } from "@/lib/auth";
import { COLORS } from "@/lib/format";
import { available as healthAvailable } from "@/lib/healthkit/native";
import { connect, isConnected, lastSyncAt, syncHealth } from "@/lib/healthkit/sync";
import { enableBackgroundSync } from "@/lib/healthkit/background";
import { useFoodHealthSync } from "@/lib/healthkit/useFoodHealthSync";
import { useHealthSyncError } from "@/lib/healthkit/useHealthSyncError";
import { invalidateDays, useUpdateProfile } from "@/lib/queries";

const STEP_GOALS = [0, 6000, 8000, 10000, 12000] as const;

function HealthCard() {
  const qc = useQueryClient();
  const [connected, setConnected] = useState(false);
  const [last, setLast] = useState<Date | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const syncError = useHealthSyncError();
  const [tick, setTick] = useState(0);
  const food = useFoodHealthSync(tick);
  const refresh = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    let cancelled = false;
    Promise.all([isConnected(), lastSyncAt()]).then(([c, l]) => {
      if (cancelled) return;
      setConnected(c);
      setLast(l);
    });
    return () => {
      cancelled = true;
    };
  }, [tick]);

  async function run() {
    setBusy(true);
    setMsg(null);
    try {
      if (!connected && !(await connect({ nutrition: true }))) {
        setMsg("Apple Health permission wasn't granted.");
        return;
      }
      void enableBackgroundSync();
      const res = await syncHealth({ force: true });
      qc.invalidateQueries({ queryKey: ["vitals"] });
      qc.invalidateQueries({ queryKey: ["vitals-recent"] });
      qc.invalidateQueries({ queryKey: ["activity"] });
      qc.invalidateQueries({ queryKey: ["health-metrics"] });
      qc.invalidateQueries({ queryKey: ["food-day"] });
      invalidateDays(qc);
      const n = new Set([...res.updated, ...res.activityUpdated, ...res.metricsUpdated, ...res.foodUpdated]).size;
      // Errors show below via useHealthSyncError.
      if (!res.errors.length) setMsg(n ? `Updated ${n} day(s).` : "Up to date.");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Sync failed");
    } finally {
      setBusy(false);
      refresh();
    }
  }

  if (!healthAvailable()) {
    return (
      <Card>
        <Eyebrow>Apple Health</Eyebrow>
        <Text className="mt-2 text-sm text-muted">Not available on this device.</Text>
      </Card>
    );
  }
  return (
    <Card className="gap-3">
      <Eyebrow>Apple Health</Eyebrow>
      <Text className="text-sm text-muted">
        {connected
          ? `Connected · last sync ${last ? last.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "never"}`
          : "Read vitals, activity, heart, body, nutrition and sleep data from Health, and save sessions as workouts."}
      </Text>
      <Button title={connected ? "Sync with Health" : "Connect Apple Health"} variant="secondary" loading={busy} onPress={run} />
      {connected && food.enabled === false && (
        <View className="gap-2 border-t border-line pt-3">
          <Text className="text-sm text-muted">
            Food: count meals other apps log in Health, and save the food you log here to Health.
          </Text>
          <Button title="Sync food with Health" variant="secondary" loading={food.busy} onPress={() => void food.enable().then(refresh)} />
          {food.error && <ErrorText>{food.error}</ErrorText>}
        </View>
      )}
      {connected && food.enabled && <Text className="text-sm text-faint">Food syncs both ways.</Text>}
      {msg && <Text className="text-sm text-faint">{msg}</Text>}
      {connected && syncError && <ErrorText>Last sync failed: {syncError}</ErrorText>}
    </Card>
  );
}

export default function SettingsScreen() {
  const { user, setUser, signOut } = useAuth();
  const profile = useUpdateProfile(setUser);
  const version = Constants.expoConfig?.version ?? "—";

  return (
    <Screen>
      <H1>Settings</H1>
      <Card>
        <Eyebrow>Account</Eyebrow>
        <Text className="mt-2 text-lg font-medium text-text">{user?.display_name || "—"}</Text>
        <Text className="text-sm text-faint">{user?.email ?? "Signed in with Apple"}</Text>
        {user?.eva_coached && <Text className="mt-2 text-xs text-sky">Coached by Eva</Text>}
      </Card>

      <Card className="gap-3">
        <Eyebrow>Units</Eyebrow>
        <View className="flex-row gap-2">
          {(["kg", "lb"] as const).map((u) => (
            <Choice key={u} label={u} active={user?.units_weight === u} disabled={profile.isPending} onPress={() => profile.mutate({ units_weight: u })} />
          ))}
        </View>
        <View className="flex-row gap-2">
          {(["km", "mi"] as const).map((u) => (
            <Choice key={u} label={u} active={user?.units_distance === u} disabled={profile.isPending} onPress={() => profile.mutate({ units_distance: u })} />
          ))}
        </View>
        {profile.isError && <ErrorText>Couldn't save.</ErrorText>}
      </Card>

      <Link href="/goals" asChild>
        <Pressable className="flex-row items-center justify-between rounded-card border border-line bg-surface p-5">
          <View>
            <Text className="font-medium text-text">Goals & routine</Text>
            <Text className="text-sm text-faint">Your goals, constraints and this week's plan</Text>
          </View>
          <Text className="text-ember">›</Text>
        </Pressable>
      </Link>

      <Card className="gap-3">
        <Eyebrow>Food</Eyebrow>
        <Text className="text-sm text-muted">Amounts in the food log</Text>
        <View className="flex-row gap-2">
          {(["metric", "imperial"] as const).map((u) => (
            <Choice
              key={u}
              label={u === "metric" ? "Metric (g, ml)" : "Imperial (oz, fl oz)"}
              active={(user?.units_food ?? "metric") === u}
              disabled={profile.isPending}
              onPress={() => profile.mutate({ units_food: u })}
            />
          ))}
        </View>
        <View className="flex-row items-center justify-between gap-3">
          <View className="flex-1">
            <Text className="text-base text-text">Add workout calories to my goal</Text>
            <Text className="text-xs text-faint">Active energy from the day&apos;s logged sessions raises that day&apos;s calorie target.</Text>
          </View>
          <Switch
            accessibilityLabel="Add workout calories to my goal"
            value={!!user?.workout_calories_adjust_target}
            disabled={profile.isPending}
            onValueChange={(v) => profile.mutate({ workout_calories_adjust_target: v })}
            trackColor={{ true: COLORS.ember, false: COLORS.line }}
          />
        </View>
        <Link href="/food/goals" asChild>
          <Pressable className="flex-row items-center justify-between py-1">
            <Text className="text-base text-text">Calorie & macro goals</Text>
            <Text className="text-ember">›</Text>
          </Pressable>
        </Link>
        <Link href="/food/manage" asChild>
          <Pressable className="flex-row items-center justify-between py-1">
            <Text className="text-base text-text">Saved meals & my foods</Text>
            <Text className="text-ember">›</Text>
          </Pressable>
        </Link>
        <Link href="/food/sources" asChild>
          <Pressable className="flex-row items-center justify-between py-1">
            <Text className="text-base text-text">Food data sources</Text>
            <Text className="text-ember">›</Text>
          </Pressable>
        </Link>
      </Card>

      <HealthCard />

      {healthAvailable() && (
        <>
          <ScalePrompt unit={user?.units_weight ?? "kg"} />
          <ScaleCard unit={user?.units_weight ?? "kg"} />
        </>
      )}

      <Card className="gap-3">
        <Eyebrow>Daily step goal</Eyebrow>
        <Text className="text-sm text-muted">
          On a planned day you haven't logged, reaching this (or a 10+ min workout in Health) counts as a partial session.
        </Text>
        <View className="flex-row flex-wrap gap-2">
          {STEP_GOALS.map((g) => (
            <Choice
              key={g}
              label={g === 0 ? "Off" : `${g / 1000}k`}
              active={(user?.step_goal ?? 10000) === g}
              disabled={profile.isPending}
              onPress={() => profile.mutate({ step_goal: g })}
            />
          ))}
        </View>
      </Card>

      <Card>
        <Eyebrow>About</Eyebrow>
        <Text className="mt-2 text-sm text-muted">
          Logs are saved on your phone first and sync when you're online.
          {user?.eva_coached ? " Your routine is tuned by Eva." : ""}
        </Text>
        <Text className="mt-3 font-mono text-xs text-faint">
          v{version} · {Updates.channel ?? "dev"} · {Updates.isEmbeddedLaunch ? "embedded" : (Updates.updateId?.slice(0, 8) ?? "")}
        </Text>
      </Card>

      <Button title="Sign out" variant="secondary" onPress={() => void signOut()} />
      <Text className="text-center text-xs" style={{ color: COLORS.faint }}>
        Signing out clears this phone's Cadence data (unsynced changes too).
      </Text>
    </Screen>
  );
}
