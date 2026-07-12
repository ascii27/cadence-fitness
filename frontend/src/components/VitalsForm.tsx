import { useState } from "react";
import { useSaveVitals } from "../lib/queries";
import type { HealthEntry, HealthEntryInput } from "../lib/types";
import StarRating from "./StarRating";
import Stepper from "./Stepper";

/** Parse a numeric text field: blank → null, else the number (or null if unparseable). */
function num(v: string): number | null {
  const t = v.trim();
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

function NumberField({
  label,
  value,
  onChange,
  suffix,
  step,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  suffix?: string;
  step?: string;
  placeholder?: string;
}) {
  return (
    <label className="flex-1">
      <span className="eyebrow mb-2 block text-faint">{label}</span>
      <div className="flex items-center rounded-xl border border-line bg-surface-2 focus-within:border-line-bright">
        <input
          type="number"
          inputMode="decimal"
          aria-label={label}
          step={step}
          value={value}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          className="tnum min-h-[52px] w-full bg-transparent px-4 font-mono text-lg text-text placeholder:text-faint focus:outline-none"
        />
        {suffix && <span className="pr-4 text-sm text-faint">{suffix}</span>}
      </div>
    </label>
  );
}

export default function VitalsForm({
  date,
  existing,
}: {
  date: string;
  existing: HealthEntry | null;
}) {
  const save = useSaveVitals();

  const [weight, setWeight] = useState(existing?.weight_kg?.toString() ?? "");
  const [systolic, setSystolic] = useState(existing?.systolic?.toString() ?? "");
  const [diastolic, setDiastolic] = useState(existing?.diastolic?.toString() ?? "");
  const [pulse, setPulse] = useState(existing?.pulse?.toString() ?? "");

  const seededMinutes = existing?.sleep_minutes ?? null;
  // Minutes are entered in 15-min blocks; snap a seeded value to the nearest block.
  const snap15 = (m: number) => Math.min(45, Math.round(m / 15) * 15);
  const [sleepH, setSleepH] = useState(seededMinutes != null ? Math.floor(seededMinutes / 60) : 0);
  const [sleepM, setSleepM] = useState(seededMinutes != null ? snap15(seededMinutes % 60) : 0);
  const [sleepTouched, setSleepTouched] = useState(false);
  const [quality, setQuality] = useState<number | null>(existing?.sleep_quality ?? null);

  const [notes, setNotes] = useState(existing?.notes ?? "");

  function touchSleep(fn: () => void) {
    setSleepTouched(true);
    fn();
  }

  function submit() {
    const haveSleep = sleepTouched || seededMinutes != null;
    const body: HealthEntryInput = {
      weight_kg: num(weight),
      systolic: num(systolic),
      diastolic: num(diastolic),
      pulse: num(pulse),
      sleep_minutes: haveSleep ? sleepH * 60 + sleepM : null,
      sleep_quality: quality,
      notes: notes.trim() || null,
    };
    save.mutate({ date, body });
  }

  const saved = save.isSuccess;
  const queued = saved && save.data != null && "queued" in save.data;

  return (
    <div className="space-y-6">
      {/* Weight */}
      <div className="card p-5">
        <NumberField label="Weight" value={weight} onChange={setWeight} suffix="kg" step="0.1" placeholder="—" />
      </div>

      {/* Blood pressure */}
      <div className="card space-y-4 p-5">
        <p className="eyebrow text-faint">Blood pressure</p>
        <div className="flex gap-3">
          <NumberField label="Systolic" value={systolic} onChange={setSystolic} suffix="mmHg" placeholder="—" />
          <NumberField label="Diastolic" value={diastolic} onChange={setDiastolic} suffix="mmHg" placeholder="—" />
        </div>
        <NumberField label="Pulse" value={pulse} onChange={setPulse} suffix="bpm" placeholder="—" />
      </div>

      {/* Sleep */}
      <div className="card space-y-5 p-5">
        <p className="eyebrow text-faint">Sleep</p>
        <div>
          <p className="mb-2.5 text-sm text-muted">Hours</p>
          <Stepper value={sleepH} onChange={(v) => touchSleep(() => setSleepH(v))} min={0} max={24} label="hours" />
        </div>
        <div>
          <p className="mb-2.5 text-sm text-muted">Minutes</p>
          <div className="grid grid-cols-4 gap-2">
            {[0, 15, 30, 45].map((m) => {
              const active = sleepM === m;
              return (
                <button
                  key={m}
                  type="button"
                  aria-label={`${m} minutes`}
                  onClick={() => touchSleep(() => setSleepM(m))}
                  className="tnum min-h-[52px] rounded-xl border bg-surface-2 font-mono text-lg transition active:scale-[0.98]"
                  style={{
                    borderColor: active ? "var(--color-ember)" : "var(--color-line)",
                    color: active ? "var(--color-ember)" : "var(--color-muted)",
                    background: active
                      ? "color-mix(in oklab, var(--color-ember) 12%, var(--color-surface-2))"
                      : undefined,
                  }}
                >
                  :{String(m).padStart(2, "0")}
                </button>
              );
            })}
          </div>
        </div>
        <div>
          <p className="mb-2.5 text-sm text-muted">Quality</p>
          <StarRating value={quality} onChange={setQuality} />
        </div>
      </div>

      {/* Notes */}
      <div>
        <p className="eyebrow mb-2.5 text-faint">Notes</p>
        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={2}
          placeholder="Anything worth noting — how you feel, meds, context…"
          className="w-full resize-none rounded-xl border border-line bg-surface-2 p-4 text-text placeholder:text-faint focus:border-line-bright"
        />
      </div>

      {save.isError && <p className="text-rose">Couldn't save. Try again.</p>}
      {saved && !save.isPending && (
        <p className="text-go">{queued ? "Saved offline — will sync when you're back online." : "Saved ✓"}</p>
      )}

      <button
        onClick={submit}
        disabled={save.isPending}
        className="min-h-[56px] w-full rounded-full bg-ember text-lg font-semibold text-ink transition active:scale-[0.98] disabled:opacity-60"
      >
        {save.isPending ? "Saving…" : "Save"}
      </button>
    </div>
  );
}
