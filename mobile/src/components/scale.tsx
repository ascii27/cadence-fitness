/** Qardio scale (ASC-230): the Settings card, and the "is this you?" prompt. */
import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import { Button, Card, ErrorText, Eyebrow } from "@/components/ui";
import type { HandledReading } from "@/lib/scale/protocol";
import type { ScalePhase } from "@/lib/scale/session";
import { answerPending, retryUnsaved } from "@/lib/scale/store";
import { useScale } from "@/lib/scale/useScale";
import type { WeightUnit } from "@/lib/types";
import { formatWeight } from "@/lib/units";

const PHASE_TEXT: Record<ScalePhase, string> = {
  off: "Not listening",
  blocked: "Bluetooth isn't available",
  searching: "Looking for your scale. Step on it to wake it.",
  waiting: "Ready. Step on the scale to weigh in.",
  connected: "Connected",
  measuring: "Measuring. Stand still…",
};

function describe(r: HandledReading, unit: WeightUnit): string {
  const fat = r.bodyFatPct == null ? "" : ` · ${r.bodyFatPct}% body fat`;
  const when = new Date(r.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  return `${formatWeight(r.weightKg, unit)}${fat} · ${when}`;
}

/** Shown wherever you might be when you step on: Today, Health and Settings. */
export function ScalePrompt({ unit }: { unit: WeightUnit }) {
  const { scale } = useScale();
  const [busy, setBusy] = useState(false);
  const reading = scale?.pending[0];
  if (!reading) return null;

  const learning = !!reading.userId && !scale.owner;
  async function answer(mine: boolean) {
    setBusy(true);
    try {
      await answerPending(reading!.key, mine);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="gap-3">
      <Eyebrow>New weigh-in</Eyebrow>
      <Text className="text-lg font-medium text-text">{describe(reading, unit)}</Text>
      <Text className="text-sm text-muted">
        {learning
          ? `The scale recognised ${reading.userName ?? "a saved user"}. Is that you? If so, Cadence will save that user's weigh-ins from now on.`
          : "The scale didn't say whose this is. Save it as yours?"}
      </Text>
      <Button title={learning ? "Yes, that's me" : "Save as mine"} loading={busy} onPress={() => void answer(true)} />
      <Button title="Not mine" variant="secondary" disabled={busy} onPress={() => void answer(false)} />
    </Card>
  );
}

export function ScaleCard({ unit }: { unit: WeightUnit }) {
  const { scale, status, healthError, pair, cancel, forget } = useScale();
  const [showRaw, setShowRaw] = useState(false);
  const [retrying, setRetrying] = useState(false);
  if (!scale) return null;
  const { device, owner, last, unsaved } = scale;
  const searching = status.phase === "searching";

  async function retry() {
    setRetrying(true);
    try {
      await retryUnsaved();
    } finally {
      setRetrying(false);
    }
  }

  return (
    <Card className="gap-3">
      <Eyebrow>Scale</Eyebrow>
      {!device && !searching && (
        <>
          <Text className="text-sm text-muted">
            Connect a QardioBase 2 and Cadence records your weight and body fat when you step on with the app open.
          </Text>
          <Button title="Connect scale" variant="secondary" onPress={() => void pair()} />
        </>
      )}
      {(device || searching) && (
        <Text className="text-sm text-muted">
          {PHASE_TEXT[status.phase]}
          {status.battery != null ? ` · battery ${status.battery}%` : ""}
        </Text>
      )}
      {!device && searching && <Button title="Cancel" variant="secondary" onPress={() => void cancel()} />}
      {device && (
        <>
          <Text className="text-sm text-muted">
            {owner
              ? `Saving weigh-ins for ${owner.userName ?? "your scale user"}. Other people's are ignored.`
              : "Cadence will ask whose weigh-in it is before saving."}
          </Text>
          {last && (
            <Text className="text-sm text-faint">
              Last: {describe(last, unit)}
              {last.outcome === "ignored" ? " · not saved" : last.outcome === "pending" ? " · waiting for your answer" : ""}
            </Text>
          )}
        </>
      )}
      {healthError && <ErrorText>{healthError}</ErrorText>}
      {status.error && <ErrorText>{status.error}</ErrorText>}
      {scale.error && <ErrorText>{scale.error}</ErrorText>}
      {unsaved.length > 0 && <Button title="Try saving again" variant="secondary" loading={retrying} onPress={() => void retry()} />}
      {device && scale.raw && (
        <Pressable accessibilityRole="button" onPress={() => setShowRaw((v) => !v)} className="py-1">
          <Text className="text-sm text-ember">{showRaw ? "Hide raw reading" : "Show raw reading"}</Text>
        </Pressable>
      )}
      {device && showRaw && scale.raw && (
        <Text selectable className="font-mono text-xs text-faint">
          {scale.raw}
        </Text>
      )}
      {device && (
        <View className="border-t border-line pt-3">
          <Button title="Forget scale" variant="ghost" onPress={() => void forget()} />
        </View>
      )}
    </Card>
  );
}
