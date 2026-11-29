/**
 * The signed-in bearer token: persisted in the Keychain (expo-secure-store),
 * cached in memory for synchronous reads, with change listeners so a 401 from
 * any request can bounce the app back to sign-in.
 */
import * as SecureStore from "expo-secure-store";

const KEY = "cadence.api_token";

let token: string | null = null;
let loaded = false;
const listeners = new Set<(t: string | null) => void>();

export async function loadToken(): Promise<string | null> {
  if (!loaded) {
    token = await SecureStore.getItemAsync(KEY);
    loaded = true;
  }
  return token;
}

export function getToken(): string | null {
  return token;
}

export async function setToken(next: string | null): Promise<void> {
  token = next;
  loaded = true;
  if (next) await SecureStore.setItemAsync(KEY, next);
  else await SecureStore.deleteItemAsync(KEY);
  listeners.forEach((fn) => fn(next));
}

export function onTokenChange(fn: (t: string | null) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Test helper. */
export function _resetSession(): void {
  token = null;
  loaded = false;
  listeners.clear();
}
