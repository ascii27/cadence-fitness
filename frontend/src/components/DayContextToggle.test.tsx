import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import DayContextToggle from "./DayContextToggle";

function renderWith(current: "normal" | "office_day") {
  const qc = new QueryClient();
  return render(
    <QueryClientProvider client={qc}>
      <DayContextToggle sessionDate="2026-07-06" current={current} />
    </QueryClientProvider>,
  );
}

describe("DayContextToggle", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) } as Response)));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("shows both options and marks the current one active", () => {
    renderWith("office_day");
    const office = screen.getByRole("button", { name: /office day/i });
    expect(office).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /normal/i })).toHaveAttribute("aria-pressed", "false");
  });

  it("posts the chosen context for the session date", async () => {
    renderWith("normal");
    await userEvent.click(screen.getByRole("button", { name: /office day/i }));
    const calls = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls.some((c) => (c[0] as string).includes("/api/sessions/day-context"))).toBe(true);
    const body = JSON.parse((calls.at(-1)![1] as RequestInit).body as string);
    expect(body).toEqual({ day_context: "office_day", session_date: "2026-07-06" });
  });
});
