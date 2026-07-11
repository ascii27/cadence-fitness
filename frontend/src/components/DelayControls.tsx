import { useState } from "react";
import type { TodayResponse } from "../lib/types";
import { weekdayLong, todayISO } from "../lib/format";
import { useDelay, useUndelay } from "../lib/queries";

/** Delay affordances for a day: offer a delay, or show the delayed/incoming
 * state with an undo. Renders nothing when the day is neither eligible nor
 * involved in a delay. */
export default function DelayControls({ data }: { data: TodayResponse }) {
  const delay = useDelay();
  const undelay = useUndelay();
  const [confirming, setConfirming] = useState(false);

  if (data.delay) {
    const d = data.delay;
    const label =
      d.direction === "away"
        ? `Delayed to ${weekdayLong(d.to_date)}`
        : `Moved from ${weekdayLong(d.from_date)}`;
    return (
      <div className="flex items-center justify-between rounded-xl border border-line bg-surface-2 px-4 py-3">
        <span className="flex items-center gap-2 text-sm text-muted">
          <span className="text-sky">↷</span> {label}
        </span>
        <button
          onClick={() => undelay.mutate(d.delay_id)}
          disabled={undelay.isPending}
          className="eyebrow text-ember disabled:opacity-60"
        >
          {undelay.isPending ? "Undoing…" : "Undo"}
        </button>
      </div>
    );
  }

  if (!data.can_delay) return null;

  if (confirming) {
    return (
      <div className="rounded-xl border border-line bg-surface-2 p-4">
        <p className="text-sm text-muted">
          Move this session to tomorrow? Tomorrow's plan will be replaced — you can undo.
        </p>
        {delay.isError && <p className="mt-2 text-sm text-rose">Couldn't delay. Try again.</p>}
        <div className="mt-3 flex gap-2">
          <button
            onClick={() => setConfirming(false)}
            className="min-h-[44px] flex-1 rounded-full border border-line bg-surface font-medium text-muted"
          >
            Cancel
          </button>
          <button
            onClick={() => delay.mutate({ session_date: data.session_date, today: todayISO() })}
            disabled={delay.isPending}
            className="min-h-[44px] flex-1 rounded-full bg-ember font-semibold text-ink transition active:scale-[0.98] disabled:opacity-60"
          >
            {delay.isPending ? "Delaying…" : "Delay"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <button
      onClick={() => setConfirming(true)}
      className="flex w-full items-center justify-center gap-1.5 rounded-full border border-line bg-surface-2 py-3 text-sm font-medium text-muted transition active:scale-[0.98]"
    >
      Delay to tomorrow →
    </button>
  );
}
