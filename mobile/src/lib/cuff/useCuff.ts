/** The cuff as the UI sees it. */
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

import { enableBackgroundSync } from "../healthkit/background";
import { connect as connectHealth } from "../healthkit/sync";
import { cuffSession, saveCuffReading } from "./index";

const K_COUNT = "cadence.cuff.count";
export type CuffCount = 1 | 3;

export function useCuffStatus() {
  return useSyncExternalStore(cuffSession.subscribe, cuffSession.status);
}

export function useCuff() {
  const status = useCuffStatus();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const [count, setCount] = useState<CuffCount>(1);

  useEffect(() => {
    void AsyncStorage.getItem(K_COUNT).then((v) => v === "3" && setCount(3), () => undefined);
  }, []);
  const chooseCount = useCallback((n: CuffCount) => {
    setCount(n);
    void AsyncStorage.setItem(K_COUNT, String(n)).catch(() => undefined);
  }, []);

  /** Ask to write to Health first: without it a reading has nowhere to go. */
  const run = useCallback(async (take: () => Promise<void>) => {
    setError(null);
    setSaved(null);
    setBusy(true);
    try {
      if (!(await connectHealth({ cuff: true }))) {
        setError("Apple Health permission wasn't granted.");
        return;
      }
      void enableBackgroundSync();
      await take();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't connect to Apple Health");
    } finally {
      setBusy(false);
    }
  }, []);

  const measure = useCallback(() => run(() => cuffSession.measure(count)), [run, count]);
  const resume = useCallback(() => run(cuffSession.resume), [run]);

  const save = useCallback(async () => {
    const r = cuffSession.status().result;
    if (!r) return;
    setError(null);
    setBusy(true);
    try {
      const res = await saveCuffReading();
      setSaved(`Saved ${r.systolic}/${r.diastolic} to Apple Health.${res?.pulseSaved === false ? " Apple Health didn't accept the pulse." : ""}`);
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      setError(`Couldn't save to Apple Health. In the Health app, check that Cadence may write blood pressure. (${why})`);
    } finally {
      setBusy(false);
    }
  }, []);

  const discard = useCallback(() => {
    setError(null);
    cuffSession.clear();
  }, []);

  return { status, busy, error, saved, count, chooseCount, measure, resume, save, discard, stop: cuffSession.stop };
}
