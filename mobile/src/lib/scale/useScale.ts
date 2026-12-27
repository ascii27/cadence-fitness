/** The scale as the UI sees it: what's remembered plus the live connection. */
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

import { enableBackgroundSync } from "../healthkit/background";
import { connect as connectHealth } from "../healthkit/sync";
import { forgetScale, scaleSession } from "./index";
import { loadScale, onScaleChange, type ScaleState } from "./store";

export function useScale() {
  const [scale, setScale] = useState<ScaleState | null>(null);
  const status = useSyncExternalStore(scaleSession.subscribe, scaleSession.status);
  const [healthError, setHealthError] = useState<string | null>(null);

  useEffect(() => {
    let changed = false;
    const offScale = onScaleChange((s) => {
      changed = true;
      setScale(s);
    });
    void loadScale().then((s) => !changed && setScale(s));
    return () => {
      changed = true;
      offScale();
    };
  }, []);

  /** Ask to write weight to Health first: without it a weigh-in has nowhere to go. */
  const pair = useCallback(async () => {
    setHealthError(null);
    try {
      if (!(await connectHealth({ scale: true }))) {
        setHealthError("Apple Health permission wasn't granted.");
        return;
      }
      void enableBackgroundSync();
      await scaleSession.pair();
    } catch (e) {
      setHealthError(e instanceof Error ? e.message : "Couldn't connect to Apple Health");
    }
  }, []);

  return { scale, status, healthError, pair, cancel: scaleSession.stop, forget: forgetScale };
}
