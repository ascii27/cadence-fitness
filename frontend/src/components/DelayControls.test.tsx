import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import DelayControls from "./DelayControls";
import type { TodayResponse } from "../lib/types";

const base: TodayResponse = {
  session_date: "2026-07-02",
  session: {} as never,
  log: null,
  readiness_answered: false,
  streak: 0,
  relativity: "future",
  can_delay: false,
  delay: null,
  day_context: "normal",
};

function renderWith(data: TodayResponse) {
  const qc = new QueryClient();
  return render(
    <QueryClientProvider client={qc}>
      <DelayControls data={data} />
    </QueryClientProvider>,
  );
}

describe("DelayControls", () => {
  it("offers a delay action on an eligible day", () => {
    renderWith({ ...base, can_delay: true });
    expect(screen.getByRole("button", { name: /delay to tomorrow/i })).toBeInTheDocument();
  });

  it("shows the delayed-to state with undo on the source day", () => {
    renderWith({
      ...base,
      session_date: "2026-07-02",
      delay: { delay_id: "d1", direction: "away", from_date: "2026-07-02", to_date: "2026-07-03" },
    });
    expect(screen.getByText(/delayed to friday/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /undo/i })).toBeInTheDocument();
  });

  it("shows the moved-from state with undo on the target day", () => {
    renderWith({
      ...base,
      session_date: "2026-07-03",
      delay: { delay_id: "d1", direction: "incoming", from_date: "2026-07-02", to_date: "2026-07-03" },
    });
    expect(screen.getByText(/moved from thursday/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /undo/i })).toBeInTheDocument();
  });

  it("renders nothing when a day is neither eligible nor delayed", () => {
    const { container } = renderWith(base);
    expect(container).toBeEmptyDOMElement();
  });
});
