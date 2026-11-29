import type { User } from "./types";

export type AuthStatus = "loading" | "signedOut" | "signedIn";

/** Where the root navigator should send the user. */
export function gate(status: AuthStatus, user: User | null): "loading" | "sign-in" | "onboarding" | "app" {
  if (status === "loading") return "loading";
  if (status === "signedOut" || !user) return "sign-in";
  return user.onboarded ? "app" : "onboarding";
}
