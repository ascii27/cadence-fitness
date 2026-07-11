import type { DayContext } from "../lib/types";
import { useDayContext } from "../lib/queries";

const OPTIONS: { value: DayContext; label: string; hint: string }[] = [
  { value: "normal", label: "Normal", hint: "Full session" },
  { value: "office_day", label: "Office day", hint: "Minimum viable" },
];

/** Mark a day as a normal or disrupted (office) day. On an office day the
 * planned workout is swapped for its minimum-viable fallback. Reversible. */
export default function DayContextToggle({
  sessionDate,
  current,
}: {
  sessionDate: string;
  current: DayContext;
}) {
  const mutation = useDayContext();

  return (
    <div className="card p-4">
      <p className="eyebrow mb-2.5 text-faint">Day context</p>
      <div className="grid grid-cols-2 gap-2">
        {OPTIONS.map((o) => {
          const active = current === o.value;
          return (
            <button
              key={o.value}
              aria-pressed={active}
              disabled={mutation.isPending}
              onClick={() => {
                if (!active) mutation.mutate({ day_context: o.value, session_date: sessionDate });
              }}
              className="min-h-[52px] rounded-xl border bg-surface-2 px-3 text-left transition active:scale-[0.98] disabled:opacity-60"
              style={{
                borderColor: active ? "var(--color-ember)" : "var(--color-line)",
                background: active
                  ? "color-mix(in oklab, var(--color-ember) 12%, var(--color-surface-2))"
                  : undefined,
              }}
            >
              <span className="block font-medium" style={{ color: active ? "var(--color-ember)" : undefined }}>
                {o.label}
              </span>
              <span className="eyebrow text-faint">{o.hint}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
