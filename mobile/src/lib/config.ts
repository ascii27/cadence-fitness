/** Build-time configuration (EXPO_PUBLIC_* is inlined by Metro per EAS profile). */
export const API_URL = (process.env.EXPO_PUBLIC_API_URL ?? "https://cadence-fitness.exe.xyz").replace(/\/$/, "");

/** Must match app.json ios.bundleIdentifier and the server's APPLE_BUNDLE_ID. */
export const BUNDLE_ID = "com.ascii27.cadence";

/** Show the dev sign-in button (server must have DEV_AUTH_BYPASS on). */
export const DEV_LOGIN_ENABLED = __DEV__ || process.env.EXPO_PUBLIC_DEV_LOGIN === "1";
