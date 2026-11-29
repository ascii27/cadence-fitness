import { useEffect, useState } from "react";

import { lastSyncError, onSyncErrorChange } from "./sync";

/** The last Apple Health sync failure, or null. Updates live as syncs run. */
export function useHealthSyncError(): string | null {
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    lastSyncError()
      .then((e) => !cancelled && setError(e))
      .catch(() => undefined);
    const off = onSyncErrorChange(setError);
    return () => {
      cancelled = true;
      off();
    };
  }, []);
  return error;
}
