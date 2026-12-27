/**
 * Connectivity + background work while signed in:
 * - drains the offline queue on reconnect, on foreground and every 30s;
 * - syncs vitals, daily activity and (when on) food from Apple Health on
 *   launch/foreground (debounced in sync.ts; failures are stored and shown,
 *   see useHealthSyncError);
 * - keeps HealthKit background delivery registered (background.ts) and
 *   refreshes cached data after a background-triggered sync;
 * - listens for the Qardio scale, if one is connected, while the app is in front;
 * - stops the blood pressure cuff if the app leaves the front mid-reading.
 */
import NetInfo from "@react-native-community/netinfo";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { AppState } from "react-native";

import { cuffSession, onCuffSynced } from "./cuff";
import { enableBackgroundSync, onBackgroundSync } from "./healthkit/background";
import { syncHealth, type HealthSyncResult } from "./healthkit/sync";
import * as queue from "./offlineQueue";
import { invalidateDays, sendQueued } from "./queries";
import { resumeScale, scaleSession } from "./scale";
import { onScaleSynced } from "./scale/store";

export function useAppSync(enabled: boolean) {
  const qc = useQueryClient();
  const [online, setOnline] = useState(true);
  const [pending, setPending] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;

    const refresh = async () => {
      const n = await queue.count();
      if (!cancelled) setPending(n);
    };

    const drain = async () => {
      if ((await queue.count()) > 0) {
        const res = await queue.flush(sendQueued);
        if (res.sent > 0) {
          invalidateDays(qc);
          qc.invalidateQueries({ queryKey: ["vitals"] });
          qc.invalidateQueries({ queryKey: ["vitals-recent"] });
          qc.invalidateQueries({ queryKey: ["food-day"] });
          qc.invalidateQueries({ queryKey: ["food-recent"] });
        }
      }
      await refresh();
    };

    const health = async () => {
      try {
        const res = await syncHealth();
        if (res.updated.length) {
          qc.invalidateQueries({ queryKey: ["vitals"] });
          qc.invalidateQueries({ queryKey: ["vitals-recent"] });
        }
        if (res.metricsUpdated.length) qc.invalidateQueries({ queryKey: ["health-metrics"] });
        if (res.foodUpdated.length) {
          qc.invalidateQueries({ queryKey: ["food-day"] });
          qc.invalidateQueries({ queryKey: ["food-recent"] });
        }
        if (res.activityUpdated.length) {
          // Activity can credit days, so streaks and adherence move too.
          invalidateDays(qc);
          qc.invalidateQueries({ queryKey: ["activity"] });
        }
      } catch {
        /* syncHealth records its own errors; this only guards storage failures */
      }
    };

    const refreshSynced = (res: Pick<HealthSyncResult, "updated" | "metricsUpdated" | "activityUpdated" | "foodUpdated">) => {
      if (res.updated.length) {
        qc.invalidateQueries({ queryKey: ["vitals"] });
        qc.invalidateQueries({ queryKey: ["vitals-recent"] });
      }
      if (res.metricsUpdated.length) qc.invalidateQueries({ queryKey: ["health-metrics"] });
      if (res.activityUpdated.length) {
        invalidateDays(qc);
        qc.invalidateQueries({ queryKey: ["activity"] });
      }
      if (res.foodUpdated.length) {
        qc.invalidateQueries({ queryKey: ["food-day"] });
        qc.invalidateQueries({ queryKey: ["food-recent"] });
      }
    };
    const unsubBg = onBackgroundSync(refreshSynced);
    const unsubScale = onScaleSynced(refreshSynced);
    const unsubCuff = onCuffSynced(refreshSynced);

    const unsubNet = NetInfo.addEventListener((state) => {
      const up = state.isConnected !== false && state.isInternetReachable !== false;
      setOnline(up);
      if (up) void drain();
    });
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") {
        void drain();
        void health();
        void enableBackgroundSync();
        void resumeScale();
      } else if (s === "background") {
        void scaleSession.stop(); // the scale takes one phone at a time
        void cuffSession.stop(); // never leave it inflating with no Stop button
      }
    });
    void drain();
    // A background launch (HealthKit wake) syncs from background.ts without
    // prompting; the foreground sync waits until the app is actually opened.
    if (AppState.currentState !== "background") {
      void health();
      void resumeScale();
    }
    void enableBackgroundSync();
    const interval = setInterval(() => void drain(), 30_000);

    return () => {
      cancelled = true;
      unsubBg();
      unsubScale();
      unsubCuff();
      void scaleSession.stop();
      void cuffSession.stop();
      unsubNet();
      sub.remove();
      clearInterval(interval);
    };
  }, [enabled, qc]);

  return { online, pending };
}
