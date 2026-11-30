import { useState } from "react";
import { Text, TextInput, View } from "react-native";

import { Stepper } from "@/components/bits";
import { Button, Card, Choice, ErrorText, Eyebrow, H1, Screen } from "@/components/ui";
import { deviceTimezone, useAuth } from "@/lib/auth";
import { COLORS, titleCase } from "@/lib/format";
import { enableBackgroundSync } from "@/lib/healthkit/background";
import { connect } from "@/lib/healthkit/sync";
import { available as healthAvailable } from "@/lib/healthkit/native";
import { EQUIPMENT_OPTIONS, emptyDraft, GOAL_OPTIONS, MAX_GOALS, PROTECT_OPTIONS, STEPS, stepError, toggleGoal } from "@/lib/onboarding";
import { submitOnboarding } from "@/lib/queries";
import type { OnboardingInput } from "@/lib/types";

export default function OnboardingScreen() {
  const { user, setUser } = useAuth();
  const [draft, setDraft] = useState<OnboardingInput>(() => emptyDraft(user?.display_name ?? null, deviceTimezone()));
  const [i, setI] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const step = STEPS[i];
  const c = draft.constraints;
  const setC = (patch: Partial<OnboardingInput["constraints"]>) => setDraft((d) => ({ ...d, constraints: { ...d.constraints, ...patch } }));

  async function finish(connectHealth: boolean) {
    setBusy(true);
    setError(null);
    try {
      if (connectHealth && (await connect().catch(() => false))) void enableBackgroundSync();
      const u = await submitOnboarding(draft);
      setUser(u); // onboarded → the root gate moves to the tabs
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save. Try again.");
    } finally {
      setBusy(false);
    }
  }

  function next() {
    const err = stepError(step, draft);
    if (err) return setError(err);
    setError(null);
    setI((n) => Math.min(STEPS.length - 1, n + 1));
  }

  return (
    <Screen>
      <Eyebrow>
        Step {i + 1} of {STEPS.length}
      </Eyebrow>

      {step === "name" && (
        <>
          <H1>What should we call you?</H1>
          <TextInput
            value={draft.display_name}
            onChangeText={(t) => setDraft((d) => ({ ...d, display_name: t }))}
            placeholder="Your name"
            placeholderTextColor={COLORS.faint}
            autoFocus
            className="min-h-[56px] rounded-xl border border-line bg-surface-2 px-4 text-lg text-text"
          />
        </>
      )}

      {step === "units" && (
        <>
          <H1>Units</H1>
          <Card className="gap-3">
            <Eyebrow>Weight</Eyebrow>
            <View className="flex-row gap-2">
              {(["kg", "lb"] as const).map((u) => (
                <Choice key={u} label={u} active={draft.units_weight === u} onPress={() => setDraft((d) => ({ ...d, units_weight: u }))} />
              ))}
            </View>
            <Eyebrow>Distance</Eyebrow>
            <View className="flex-row gap-2">
              {(["km", "mi"] as const).map((u) => (
                <Choice key={u} label={u} active={draft.units_distance === u} onPress={() => setDraft((d) => ({ ...d, units_distance: u }))} />
              ))}
            </View>
          </Card>
        </>
      )}

      {step === "goals" && (
        <>
          <H1>Your goals</H1>
          <Text className="text-muted">Pick up to {MAX_GOALS}.</Text>
          <View className="flex-row flex-wrap gap-2">
            {GOAL_OPTIONS.map((g) => (
              <Choice
                key={g.key}
                label={g.label}
                active={draft.goals.includes(g.key)}
                className="min-w-[45%]"
                onPress={() => setDraft((d) => ({ ...d, goals: toggleGoal(d.goals, g.key) }))}
              />
            ))}
          </View>
        </>
      )}

      {step === "constraints" && (
        <>
          <H1>Your week</H1>
          <Card className="gap-5">
            <View>
              <Eyebrow className="mb-2.5">Days per week</Eyebrow>
              <Stepper value={c.days_per_week} min={1} max={7} onChange={(v) => setC({ days_per_week: v })} label="days" />
            </View>
            <View>
              <Eyebrow className="mb-2.5">Minutes per session</Eyebrow>
              <Stepper value={c.minutes_per_session} min={5} max={240} step={5} onChange={(v) => setC({ minutes_per_session: v })} label="minutes" />
            </View>
            <View>
              <Eyebrow className="mb-2.5">Equipment</Eyebrow>
              <View className="flex-row gap-2">
                {EQUIPMENT_OPTIONS.map((e) => (
                  <Choice key={e.key} label={e.label} active={c.equipment === e.key} onPress={() => setC({ equipment: e.key })} />
                ))}
              </View>
            </View>
            <View>
              <Eyebrow className="mb-2.5">Joints to protect</Eyebrow>
              <View className="flex-row flex-wrap gap-2">
                {PROTECT_OPTIONS.map((p) => (
                  <Choice
                    key={p}
                    label={titleCase(p)}
                    active={c.protect.includes(p)}
                    color={COLORS.go}
                    className="min-w-[30%]"
                    onPress={() => setC({ protect: c.protect.includes(p) ? c.protect.filter((x) => x !== p) : [...c.protect, p] })}
                  />
                ))}
              </View>
            </View>
          </Card>
        </>
      )}

      {step === "health" && (
        <>
          <H1>Connect Apple Health</H1>
          <Text className="text-muted">
            Cadence can read your weight, blood pressure, sleep and workouts to fill in your vitals and logs, and save your sessions as workouts.
            Things you type always win over imported values.
          </Text>
        </>
      )}

      {error && <ErrorText>{error}</ErrorText>}

      {step === "health" ? (
        <View className="gap-3">
          {healthAvailable() && <Button title="Connect Apple Health" loading={busy} onPress={() => finish(true)} />}
          <Button title={healthAvailable() ? "Skip for now" : "Finish"} variant="secondary" disabled={busy} onPress={() => finish(false)} />
        </View>
      ) : (
        <View className="flex-row gap-3">
          {i > 0 && <Button title="Back" variant="secondary" className="flex-1" onPress={() => setI(i - 1)} />}
          <Button title="Next" className="flex-[2]" onPress={next} />
        </View>
      )}
    </Screen>
  );
}
