import { useState } from "react";
import { useVitals } from "../lib/queries";
import { isoAddDays, relativeDayWord, shortDate, todayISO } from "../lib/format";
import VitalsForm from "../components/VitalsForm";
import RecentVitals from "../components/RecentVitals";
import Skeleton from "../components/Skeleton";

export default function HealthPage() {
  const today = todayISO();
  const [date, setDate] = useState(today);
  const day = useVitals(date);

  const atToday = date >= today;

  return (
    <div className="space-y-6 stagger">
      <div className="flex items-center justify-between">
        <div>
          <p className="eyebrow text-faint">Daily vitals</p>
          <h1 className="mt-1 font-display text-2xl">Health</h1>
        </div>
        {/* Day navigator: back one day / forward (capped at today). */}
        <div className="flex items-center gap-1">
          <button
            aria-label="previous day"
            onClick={() => setDate((d) => isoAddDays(d, -1))}
            className="grid h-11 w-11 place-items-center rounded-xl border border-line bg-surface-2 text-muted transition active:scale-95"
          >
            ‹
          </button>
          <span className="tnum min-w-[92px] text-center font-mono text-sm text-muted">
            {relativeDayWord(date)}
            <span className="ml-1 text-faint">{shortDate(date)}</span>
          </span>
          <button
            aria-label="next day"
            disabled={atToday}
            onClick={() => setDate((d) => isoAddDays(d, 1))}
            className="grid h-11 w-11 place-items-center rounded-xl border border-line bg-surface-2 text-muted transition active:scale-95 disabled:opacity-30"
          >
            ›
          </button>
        </div>
      </div>

      {day.isLoading ? (
        <Skeleton className="h-96 w-full" />
      ) : (
        // Remount (re-seed state from the day's entry) when the date changes.
        <VitalsForm key={date} date={date} existing={day.data ?? null} />
      )}

      <RecentVitals activeDate={date} onSelect={setDate} />
    </div>
  );
}
