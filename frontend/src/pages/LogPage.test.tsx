import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import LogPage from "./LogPage";
import type { TodayResponse } from "../lib/types";

const PAST_DATE = "2026-07-02"; // a Thursday, in the past relative to "today"

const pastDay: TodayResponse = {
  session_date: PAST_DATE,
  relativity: "past",
  readiness_answered: false,
  streak: 3,
  can_delay: false,
  delay: null,
  day_context: "normal",
  session: {
    day_of_week: "thursday",
    session_type: "run",
    label: "Thursday Long Run",
    modality: "steady",
    duration_minutes: 50,
    exercises: [],
    hr_zone: null,
    hr_cap_bpm: null,
    progression_rule: null,
    is_rest: false,
    swapped: false,
    swap_reason: null,
    routine_version: 1,
  },
  log: {
    log_id: "log-thu",
    logged_at: "2026-07-02T10:00:00Z",
    session_date: PAST_DATE,
    day_of_week: "thursday",
    session_type: "run",
    label: "Thursday Long Run",
    status: "partial",
    swap_reason: null,
    readiness: null,
    duration_minutes: 42,
    rounds_completed: null,
    rating: 4,
    notes: "legs felt heavy",
    source: "manual",
    health_metrics: {},
    routine_version: 1,
    day_context: "normal",
    variant: "primary",
  },
};

const officeDay: TodayResponse = {
  session_date: "2026-07-06",
  relativity: "today",
  readiness_answered: false,
  streak: 0,
  can_delay: false,
  delay: null,
  day_context: "office_day",
  log: null,
  session: {
    day_of_week: "monday",
    session_type: "mobility",
    label: "Desk Reset",
    modality: "continuous",
    duration_minutes: 10,
    exercises: [],
    hr_zone: null,
    hr_cap_bpm: null,
    progression_rule: null,
    is_rest: false,
    swapped: true,
    swap_reason: "office_day",
    routine_version: 1,
  },
};

function renderPastLog() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[`/log?date=${PAST_DATE}`]}>
        <LogPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("LogPage editing a past entry", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn((path: string) => {
        // Regression guard: a past ?date must load that day, NOT /today.
        if (path.includes(`/api/sessions/day/${PAST_DATE}`)) {
          return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(pastDay) } as Response);
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ ...pastDay, session_date: "2026-07-04", relativity: "today", log: null }),
        } as Response);
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("loads the target day (not today) and prefills the existing log", async () => {
    renderPastLog();

    // The existing note must be prefilled so the user is editing their real value.
    const notes = (await screen.findByPlaceholderText(/Anything worth telling Eva/i)) as HTMLTextAreaElement;
    await waitFor(() => expect(notes.value).toBe("legs felt heavy"));

    // It must have loaded the past day's endpoint, not the /today endpoint.
    const calls = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0] as string);
    expect(calls.some((p) => p.includes(`/api/sessions/day/${PAST_DATE}`))).toBe(true);
    expect(calls.some((p) => p.includes("/api/sessions/today"))).toBe(false);

    // The past day's own label must be shown (not today's plan).
    expect(screen.getByText("Thursday Long Run")).toBeInTheDocument();
  });
});

describe("LogPage on an office-day fallback", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(officeDay) } as Response)),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("shows the office-day note (fallback counts as a partial)", async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={["/log"]}>
          <LogPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText(/counts as a partial/i)).toBeInTheDocument();
  });
});
