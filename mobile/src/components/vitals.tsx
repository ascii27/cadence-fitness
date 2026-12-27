import { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";

import { StarRating, Stepper } from "@/components/bits";
import { Button, Card, ErrorText, Eyebrow } from "@/components/ui";
import { COLORS, shortDate } from "@/lib/format";
import { useRecentVitals, useSaveVitals } from "@/lib/queries";
import type { HealthEntry, HealthEntryInput, WeightUnit } from "@/lib/types";
import { displayToKg, formatWeight, kgToDisplay } from "@/lib/units";

/** Blank → null; else the number (null if unparseable). */
export function num(v: string): number | null {
  const t = v.trim().replace(",", ".");
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

function FromHealth({ entry, field }: { entry: HealthEntry | null; field: string }) {
  if (entry?.field_sources?.[field] !== "healthkit") return null;
  return <Text className="text-[10px] uppercase tracking-widest text-rose">♥ Health</Text>;
}

function NumberField({
  label,
  value,
  onChange,
  suffix,
  decimal,
  badge,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  suffix?: string;
  decimal?: boolean;
  badge?: React.ReactNode;
}) {
  return (
    <View className="flex-1">
      <View className="mb-2 flex-row items-center justify-between">
        <Eyebrow>{label}</Eyebrow>
        {badge}
      </View>
      <View className="flex-row items-center rounded-xl border border-line bg-surface-2">
        <TextInput
          accessibilityLabel={label}
          keyboardType={decimal ? "decimal-pad" : "number-pad"}
          value={value}
          placeholder="—"
          placeholderTextColor={COLORS.faint}
          onChangeText={onChange}
          className="min-h-[52px] flex-1 px-4 font-mono text-lg text-text"
        />
        {suffix ? <Text className="pr-4 text-sm text-faint">{suffix}</Text> : null}
      </View>
    </View>
  );
}

export function VitalsForm({ date, existing, unit }: { date: string; existing: HealthEntry | null; unit: WeightUnit }) {
  const save = useSaveVitals();
  const [initial, setInitial] = useState(() => ({
    weight: existing?.weight_kg != null ? String(kgToDisplay(existing.weight_kg, unit)) : "",
    systolic: existing?.systolic?.toString() ?? "",
    diastolic: existing?.diastolic?.toString() ?? "",
    pulse: existing?.pulse?.toString() ?? "",
  }));
  const [weight, setWeight] = useState(existing?.weight_kg != null ? String(kgToDisplay(existing.weight_kg, unit)) : "");
  // A weigh-in can arrive while the form is open (ASC-230): show it, unless
  // the user has typed a weight.
  const synced = existing?.weight_kg != null ? String(kgToDisplay(existing.weight_kg, unit)) : "";
  if (synced !== initial.weight && weight === initial.weight) {
    setInitial({ ...initial, weight: synced });
    setWeight(synced);
  }
  const [systolic, setSystolic] = useState(existing?.systolic?.toString() ?? "");
  const [diastolic, setDiastolic] = useState(existing?.diastolic?.toString() ?? "");
  const [pulse, setPulse] = useState(existing?.pulse?.toString() ?? "");
  const seeded = existing?.sleep_minutes ?? null;
  const snap15 = (m: number) => Math.min(45, Math.round(m / 15) * 15);
  const [sleepH, setSleepH] = useState(seeded != null ? Math.floor(seeded / 60) : 0);
  const [sleepM, setSleepM] = useState(seeded != null ? snap15(seeded % 60) : 0);
  const [sleepTouched, setSleepTouched] = useState(false);
  const [quality, setQuality] = useState<number | null>(existing?.sleep_quality ?? null);
  const [notes, setNotes] = useState(existing?.notes ?? "");

  // Only send fields the user actually changed, so a re-save doesn't claim
  // HealthKit-imported values as "manual" (manual values win future imports).
  function submit() {
    const body: HealthEntryInput = {};
    // Compare against what the form was seeded with (display units).
    if (weight.trim() !== initial.weight) {
      const w = num(weight);
      body.weight_kg = w == null ? null : displayToKg(w, unit);
    }
    if (systolic.trim() !== initial.systolic) body.systolic = num(systolic);
    if (diastolic.trim() !== initial.diastolic) body.diastolic = num(diastolic);
    if (pulse.trim() !== initial.pulse) body.pulse = num(pulse);
    if (sleepTouched) body.sleep_minutes = sleepH * 60 + sleepM;
    if (quality !== (existing?.sleep_quality ?? null)) body.sleep_quality = quality;
    const n = notes.trim() || null;
    if (n !== (existing?.notes ?? null)) body.notes = n;
    if (Object.keys(body).length === 0) return;
    save.mutate({ date, body });
  }

  const queued = save.isSuccess && save.data != null && "queued" in save.data;
  return (
    <View className="gap-4">
      <Card>
        <NumberField label="Weight" value={weight} onChange={setWeight} suffix={unit} decimal badge={<FromHealth entry={existing} field="weight_kg" />} />
      </Card>
      <Card className="gap-4">
        <View className="flex-row items-center justify-between">
          <Eyebrow>Blood pressure</Eyebrow>
          <FromHealth entry={existing} field="systolic" />
        </View>
        <View className="flex-row gap-3">
          <NumberField label="Systolic" value={systolic} onChange={setSystolic} suffix="mmHg" />
          <NumberField label="Diastolic" value={diastolic} onChange={setDiastolic} suffix="mmHg" />
        </View>
        <NumberField label="Pulse" value={pulse} onChange={setPulse} suffix="bpm" />
      </Card>
      <Card className="gap-5">
        <View className="flex-row items-center justify-between">
          <Eyebrow>Sleep</Eyebrow>
          <FromHealth entry={existing} field="sleep_minutes" />
        </View>
        <View>
          <Text className="mb-2.5 text-sm text-muted">Hours</Text>
          <Stepper value={sleepH} onChange={(v) => (setSleepTouched(true), setSleepH(v))} min={0} max={24} label="hours" />
        </View>
        <View>
          <Text className="mb-2.5 text-sm text-muted">Minutes</Text>
          <View className="flex-row gap-2">
            {[0, 15, 30, 45].map((m) => (
              <Pressable
                key={m}
                accessibilityLabel={`${m} minutes`}
                onPress={() => (setSleepTouched(true), setSleepM(m))}
                className="min-h-[52px] flex-1 items-center justify-center rounded-xl border bg-surface-2"
                style={{ borderColor: sleepM === m ? COLORS.ember : COLORS.line }}
              >
                <Text className="font-mono text-lg" style={{ color: sleepM === m ? COLORS.ember : COLORS.muted }}>
                  :{String(m).padStart(2, "0")}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>
        <View>
          <Text className="mb-2.5 text-sm text-muted">Quality</Text>
          <StarRating value={quality} onChange={setQuality} />
        </View>
      </Card>
      <View>
        <Eyebrow className="mb-2.5">Notes</Eyebrow>
        <TextInput
          value={notes}
          onChangeText={setNotes}
          multiline
          placeholder="Anything worth noting — how you feel, meds, context…"
          placeholderTextColor={COLORS.faint}
          className="min-h-[72px] rounded-xl border border-line bg-surface-2 p-4 text-text"
        />
      </View>
      {save.isError && <ErrorText>Couldn't save. Try again.</ErrorText>}
      {save.isSuccess && !save.isPending && (
        <Text className="text-go">{queued ? "Saved offline — will sync when you're back online." : "Saved ✓"}</Text>
      )}
      <Button title="Save" loading={save.isPending} onPress={submit} />
    </View>
  );
}

function sleepLabel(mins: number | null): string | null {
  if (mins == null) return null;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

export function RecentVitals({ activeDate, onSelect, unit }: { activeDate: string; onSelect: (d: string) => void; unit: WeightUnit }) {
  const recent = useRecentVitals(14);
  if (!recent.data?.length) return null;
  return (
    <View>
      <Eyebrow className="mb-2.5">Recent</Eyebrow>
      <View className="gap-2">
        {recent.data.map((e) => {
          const bp = e.systolic != null && e.diastolic != null ? `${e.systolic}/${e.diastolic}` : null;
          const parts = [
            formatWeight(e.weight_kg, unit) && `wt ${formatWeight(e.weight_kg, unit)}`,
            bp && `bp ${bp}`,
            sleepLabel(e.sleep_minutes) && `sleep ${sleepLabel(e.sleep_minutes)}`,
          ].filter(Boolean);
          return (
            <Pressable
              key={e.entry_date}
              onPress={() => onSelect(e.entry_date)}
              className="flex-row items-center gap-3 rounded-xl border bg-surface-2 px-4 py-3"
              style={{ borderColor: e.entry_date === activeDate ? COLORS.ember : COLORS.line }}
            >
              <Text className="w-14 font-mono text-sm text-faint">{shortDate(e.entry_date)}</Text>
              <Text className="flex-1 font-mono text-sm text-muted">{parts.join("  ·  ")}</Text>
              {e.sleep_quality != null && <Text className="text-sm text-amber">{"★".repeat(e.sleep_quality)}</Text>}
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
