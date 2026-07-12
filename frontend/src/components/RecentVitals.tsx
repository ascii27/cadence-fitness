import { useRecentVitals } from "../lib/queries";
import type { HealthEntry } from "../lib/types";
import { shortDate } from "../lib/format";

function sleepLabel(mins: number | null): string | null {
  if (mins == null) return null;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

function Metric({ label, value }: { label: string; value: string | null }) {
  if (value == null) return null;
  return (
    <span className="tnum whitespace-nowrap font-mono text-sm text-muted">
      <span className="text-faint">{label} </span>
      {value}
    </span>
  );
}

export default function RecentVitals({
  activeDate,
  onSelect,
}: {
  activeDate: string;
  onSelect: (date: string) => void;
}) {
  const recent = useRecentVitals(14);

  if (!recent.data || recent.data.length === 0) return null;

  return (
    <div>
      <p className="eyebrow mb-2.5 text-faint">Recent</p>
      <div className="space-y-2">
        {recent.data.map((e: HealthEntry) => {
          const active = e.entry_date === activeDate;
          const bp = e.systolic != null && e.diastolic != null ? `${e.systolic}/${e.diastolic}` : null;
          return (
            <button
              key={e.entry_date}
              onClick={() => onSelect(e.entry_date)}
              className="flex w-full items-center gap-3 rounded-xl border bg-surface-2 px-4 py-3 text-left transition active:scale-[0.99]"
              style={{ borderColor: active ? "var(--color-ember)" : "var(--color-line)" }}
            >
              <span className="w-14 shrink-0 font-mono text-sm text-faint">{shortDate(e.entry_date)}</span>
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <Metric label="wt" value={e.weight_kg != null ? `${e.weight_kg} kg` : null} />
                <Metric label="bp" value={bp} />
                <Metric label="sleep" value={sleepLabel(e.sleep_minutes)} />
                {e.sleep_quality != null && (
                  <span className="tnum whitespace-nowrap font-mono text-sm text-amber">
                    {"★".repeat(e.sleep_quality)}
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
