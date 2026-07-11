import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import VitalsForm from "./VitalsForm";
import type { HealthEntry } from "../lib/types";

const DATE = "2026-07-11";

function renderForm(existing: HealthEntry | null) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui: ReactNode = (
    <QueryClientProvider client={qc}>
      <VitalsForm key={DATE} date={DATE} existing={existing} />
    </QueryClientProvider>
  );
  return render(ui);
}

/** Return the parsed JSON body of the most recent fetch PUT. */
function lastPutBody() {
  const calls = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls;
  const last = calls[calls.length - 1];
  return { path: last[0] as string, body: JSON.parse((last[1] as RequestInit).body as string) };
}

describe("VitalsForm", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ entry_date: DATE }) } as Response),
      ),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("submits entered vitals as a PUT with sleep converted to total minutes", async () => {
    renderForm(null);

    fireEvent.change(screen.getByLabelText("Weight"), { target: { value: "80.5" } });
    // 7h 03m of sleep via the steppers.
    for (let i = 0; i < 7; i++) fireEvent.click(screen.getByLabelText("increase hours"));
    for (let i = 0; i < 3; i++) fireEvent.click(screen.getByLabelText("increase minutes"));

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
    const { path, body } = lastPutBody();
    expect(path).toBe(`/api/vitals/${DATE}`);
    expect(body.weight_kg).toBe(80.5);
    expect(body.sleep_minutes).toBe(7 * 60 + 3);
  });

  it("seeds from an existing entry and preserves untouched sleep on save", async () => {
    renderForm({
      entry_date: DATE,
      weight_kg: 79.2,
      systolic: 118,
      diastolic: 76,
      pulse: 58,
      sleep_minutes: 445, // 7h25m
      sleep_quality: 4,
      notes: "rested",
      source: "manual",
      updated_at: "2026-07-11T07:00:00",
    });

    // Existing weight is prefilled.
    expect((screen.getByLabelText("Weight") as HTMLInputElement).value).toBe("79.2");

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());

    const { body } = lastPutBody();
    expect(body.sleep_minutes).toBe(445); // untouched sleep preserved, not zeroed
    expect(body.systolic).toBe(118);
  });

  it("sends null sleep when sleep is untouched on a fresh entry", async () => {
    renderForm(null);
    fireEvent.change(screen.getByLabelText("Weight"), { target: { value: "80" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
    const { body } = lastPutBody();
    expect(body.weight_kg).toBe(80);
    expect(body.sleep_minutes).toBeNull();
  });
});
