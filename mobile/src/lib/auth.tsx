/**
 * Auth state: bearer token (Keychain) + the signed-in user. One account per
 * device; signing out wipes the token, query cache, offline queue and Health
 * sync state.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as AppleAuthentication from "expo-apple-authentication";
import { getCalendars } from "expo-localization";
import { useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import { api, UnauthorizedError } from "./api";
import { disableBackgroundSync } from "./healthkit/background";
import { clearHealthState } from "./healthkit/sync";
import * as queue from "./offlineQueue";
import { loadToken, onTokenChange, setToken } from "./session";
import { forgetCuff } from "./cuff";
import { forgetScale } from "./scale";
import type { AuthStatus } from "./gate";
import type { AuthResult, User } from "./types";

const USER_KEY = "cadence.user";

export { gate, type AuthStatus } from "./gate";

export function deviceTimezone(): string | null {
  try {
    return getCalendars()[0]?.timeZone ?? null;
  } catch {
    return null;
  }
}

interface AuthContextValue {
  status: AuthStatus;
  user: User | null;
  setUser: (u: User | null) => void;
  signInWithApple: () => Promise<void>;
  devLogin: (fresh: boolean) => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<AuthStatus>("loading");
  const [user, setUserState] = useState<User | null>(null);

  const setUser = useCallback((u: User | null) => {
    setUserState(u);
    if (u) void AsyncStorage.setItem(USER_KEY, JSON.stringify(u));
    else void AsyncStorage.removeItem(USER_KEY);
  }, []);

  const wipeLocal = useCallback(async () => {
    qc.clear();
    await Promise.all([queue.clear(), clearHealthState(), disableBackgroundSync(), forgetScale(), forgetCuff()]);
  }, [qc]);

  // Boot: restore the token and fetch the user (cached user survives offline boot).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const token = await loadToken();
      if (!token) {
        if (!cancelled) setStatus("signedOut");
        return;
      }
      try {
        const me = await api.get<User>("/api/auth/me");
        if (cancelled) return;
        setUser(me);
        setStatus("signedIn");
      } catch (e) {
        if (cancelled) return;
        if (e instanceof UnauthorizedError) {
          setStatus("signedOut");
        } else {
          // Offline at launch: use the cached profile and keep the token.
          const cached = await AsyncStorage.getItem(USER_KEY);
          if (cancelled) return;
          if (cached) {
            setUserState(JSON.parse(cached) as User);
            setStatus("signedIn");
          } else {
            setStatus("signedOut");
          }
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [setUser]);

  // Any 401 clears the token → back to sign-in, wiping this account's local data.
  useEffect(
    () =>
      onTokenChange((t) => {
        if (t === null) {
          setUser(null);
          setStatus("signedOut");
          void wipeLocal();
        }
      }),
    [wipeLocal, setUser],
  );

  const finish = useCallback(async (res: AuthResult) => {
    await setToken(res.token);
    let u = res.user;
    // Record the device timezone so "today" is computed in the user's day.
    const tz = deviceTimezone();
    if (tz && tz !== u.timezone) {
      try {
        u = await api.patch<User>("/api/me/profile", { timezone: tz });
      } catch {
        /* non-fatal */
      }
    }
    setUser(u);
    setStatus("signedIn");
  }, [setUser]);

  const signInWithApple = useCallback(async () => {
    const cred = await AppleAuthentication.signInAsync({
      requestedScopes: [
        AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
        AppleAuthentication.AppleAuthenticationScope.EMAIL,
      ],
    });
    if (!cred.identityToken) throw new Error("Apple did not return an identity token");
    const fullName = cred.fullName ? AppleAuthentication.formatFullName(cred.fullName).trim() : "";
    const res = await api.post<AuthResult>("/api/auth/apple", {
      identity_token: cred.identityToken,
      full_name: fullName || undefined,
    });
    await finish(res);
  }, [finish]);

  const devLogin = useCallback(
    async (fresh: boolean) => {
      const res = await api.post<AuthResult>("/api/auth/dev-login", { fresh });
      await finish(res);
    },
    [finish],
  );

  const signOut = useCallback(async () => {
    try {
      await api.post("/api/auth/logout");
    } catch {
      /* offline: the token is dropped locally anyway */
    }
    await setToken(null); // triggers the listener → signedOut + wipe
  }, []);

  const value = useMemo(
    () => ({ status, user, setUser, signInWithApple, devLogin, signOut }),
    [status, user, setUser, signInWithApple, devLogin, signOut],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth outside AuthProvider");
  return ctx;
}
