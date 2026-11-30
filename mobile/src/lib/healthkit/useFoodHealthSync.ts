/**
 * Turning on food sync with Apple Health (ASC-86), from Settings or the Food
 * section: asks for the nutrition permissions, then syncs right away.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";

import { enableBackgroundSync } from "./background";
import { available } from "./native";
import { connect, nutritionEnabled, syncHealth } from "./sync";

/** `refreshKey`: re-read the on/off state when it changes (e.g. after Connect). */
export function useFoodHealthSync(refreshKey: unknown = 0) {
  const qc = useQueryClient();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void nutritionEnabled().then((on) => !cancelled && setEnabled(on));
    return () => {
      cancelled = true;
    };
  }, [refreshKey]);

  const enable = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      if (!(await connect({ nutrition: true }))) {
        setError("Apple Health permission wasn't granted.");
        return;
      }
      setEnabled(true);
      await enableBackgroundSync(); // start waking on food from other apps
      await syncHealth({ force: true });
      qc.invalidateQueries({ queryKey: ["food-day"] });
      qc.invalidateQueries({ queryKey: ["food-recent"] });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't turn on food sync");
    } finally {
      setBusy(false);
    }
  }, [qc]);

  return { available: available(), enabled, busy, error, enable };
}
