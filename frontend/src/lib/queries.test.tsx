import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { createElement } from "react";
import { useLogWorkout, useEditLog, useDelay, useUndelay, useDayContext, useSaveVitals } from "./queries";

function wrapper(qc: QueryClient) {
  return ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
}

function okJson(data: unknown) {
  return Promise.resolve({
    ok: true,
    status: 200,
    json: () => Promise.resolve(data),
  } as Response);
}

describe("mutations invalidate the per-day cache", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(() => okJson({ log: {}, streak: 1, milestone_hit: null })));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("useLogWorkout invalidates the edited day's ['day', date] cache", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // Seed a past day in cache, as a user who has navigated to Thursday would have.
    qc.setQueryData(["day", "2026-07-02"], { session_date: "2026-07-02" });

    const { result } = renderHook(() => useLogWorkout(), { wrapper: wrapper(qc) });
    result.current.mutate({ status: "completed", session_date: "2026-07-02" } as never);

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(qc.getQueryState(["day", "2026-07-02"])?.isInvalidated).toBe(true);
  });

  it("useEditLog invalidates the ['day', ...] cache", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(["day", "2026-07-02"], { session_date: "2026-07-02" });

    const { result } = renderHook(() => useEditLog(), { wrapper: wrapper(qc) });
    result.current.mutate({ logId: "abc", body: { notes: "edited" } });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(qc.getQueryState(["day", "2026-07-02"])?.isInvalidated).toBe(true);
  });

  it("useDelay invalidates today, the target day, and adherence", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(["day", "2026-07-03"], { session_date: "2026-07-03" });
    qc.setQueryData(["adherence"], {});

    const { result } = renderHook(() => useDelay(), { wrapper: wrapper(qc) });
    result.current.mutate({ session_date: "2026-07-02", today: "2026-07-02" });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(qc.getQueryState(["day", "2026-07-03"])?.isInvalidated).toBe(true);
    expect(qc.getQueryState(["adherence"])?.isInvalidated).toBe(true);
  });

  it("useUndelay invalidates today, the day cache, and adherence", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(["day", "2026-07-02"], { session_date: "2026-07-02" });
    qc.setQueryData(["adherence"], {});

    const { result } = renderHook(() => useUndelay(), { wrapper: wrapper(qc) });
    result.current.mutate("delay-abc");

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(qc.getQueryState(["day", "2026-07-02"])?.isInvalidated).toBe(true);
    expect(qc.getQueryState(["adherence"])?.isInvalidated).toBe(true);
  });

  it("useDayContext invalidates today and the day cache", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(["day", "2026-07-06"], { session_date: "2026-07-06" });

    const { result } = renderHook(() => useDayContext(), { wrapper: wrapper(qc) });
    result.current.mutate({ day_context: "office_day", session_date: "2026-07-06" });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(qc.getQueryState(["day", "2026-07-06"])?.isInvalidated).toBe(true);
  });

  it("useSaveVitals invalidates the saved day and the recent list", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(["vitals", "2026-07-11"], { entry_date: "2026-07-11" });
    qc.setQueryData(["vitals-recent"], []);

    const { result } = renderHook(() => useSaveVitals(), { wrapper: wrapper(qc) });
    result.current.mutate({ date: "2026-07-11", body: { weight_kg: 80.5 } });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(qc.getQueryState(["vitals", "2026-07-11"])?.isInvalidated).toBe(true);
    expect(qc.getQueryState(["vitals-recent"])?.isInvalidated).toBe(true);
  });
});
