/** QardioArm blood pressure cuff (ASC-231): measure, check, then save. */
import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import { Button, Card, ErrorText, Eyebrow } from "@/components/ui";
import type { CuffPhase } from "@/lib/cuff/session";
import { useCuff } from "@/lib/cuff/useCuff";

const PHASE_TEXT: Record<Exclude<CuffPhase, "idle">, string> = {
  searching: "Looking for your cuff. Unwrap it to wake it.",
  connecting: "Connecting. If iOS asks to pair, tap Pair.",
  measuring: "Measuring. Sit still and don't talk.",
  stopping: "Stopping…",
};

export function CuffCard() {
  const { status, busy, error, saved, measure, save, discard, stop } = useCuff();
  const [showRaw, setShowRaw] = useState(false);
  const { phase, pressure, battery, result, raw } = status;

  return (
    <Card className="gap-3">
      <Eyebrow>Blood pressure cuff</Eyebrow>

      {phase !== "idle" ? (
        <>
          {phase === "measuring" && (
            <View className="flex-row items-baseline gap-2">
              <Text className="font-mono text-4xl text-text">{pressure ?? "—"}</Text>
              <Text className="text-sm text-faint">mmHg in the cuff</Text>
            </View>
          )}
          <Text className="text-sm text-muted">
            {PHASE_TEXT[phase]}
            {battery != null && phase === "measuring" ? ` · battery ${battery}%` : ""}
          </Text>
          <Button title="Stop" loading={phase === "stopping"} onPress={() => void stop()} />
        </>
      ) : result ? (
        <>
          <View className="flex-row items-baseline gap-2">
            <Text className="font-mono text-4xl text-text">{`${result.systolic}/${result.diastolic}`}</Text>
            <Text className="text-sm text-faint">mmHg</Text>
          </View>
          <Text className="text-sm text-muted">
            {result.pulse == null ? "No pulse reading" : `Pulse ${result.pulse} bpm`}
            {` · ${new Date(result.at).toLocaleTimeString(undefined, { timeStyle: "short" })}`}
          </Text>
          {result.moved && <Text className="text-sm text-amber">The cuff noticed movement. Consider measuring again.</Text>}
          {result.irregular && <Text className="text-sm text-amber">The cuff noticed an irregular pulse during this reading.</Text>}
          <Button title="Save" loading={busy} onPress={() => void save()} />
          <View className="flex-row gap-2">
            <Button className="flex-1" title="Measure again" variant="secondary" disabled={busy} onPress={() => void measure()} />
            <Button className="flex-1" title="Discard" variant="ghost" disabled={busy} onPress={discard} />
          </View>
        </>
      ) : (
        <>
          <Text className="text-sm text-muted">
            Wrap your QardioArm around your bare upper arm. Sit with your back supported and your arm at heart height.
          </Text>
          <Button title="Measure blood pressure" variant="secondary" loading={busy} onPress={() => void measure()} />
        </>
      )}

      {saved && phase === "idle" && !result && <Text className="text-go">{saved}</Text>}
      {error && <ErrorText>{error}</ErrorText>}
      {status.error && <ErrorText>{status.error}</ErrorText>}
      {phase === "idle" && raw && (
        <Pressable accessibilityRole="button" onPress={() => setShowRaw((v) => !v)} className="py-1">
          <Text className="text-sm text-ember">{showRaw ? "Hide raw reading" : "Show raw reading"}</Text>
        </Pressable>
      )}
      {phase === "idle" && raw && showRaw && (
        <Text selectable className="font-mono text-xs text-faint">
          {raw}
        </Text>
      )}
    </Card>
  );
}
