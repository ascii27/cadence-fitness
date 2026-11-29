# Cadence iOS App (React Native / Expo) + Multi-user API — Design

Agreed with Michael on 2026-11-29 (Linear ASC-60). Today's stack is FastAPI + React/Vite PWA; the app
uses **Expo + EAS**; all existing data carries over, with Eva/Jester unchanged for Michael.

## Intent

Cadence moves from a single-user web PWA to a native **iOS-only** React Native app backed by a
**multi-user cloud API**. The web SPA is deprecated and removed.

**Why:** native access to **HealthKit**. Vitals and workouts flow in from Apple Health instead of being
typed, Cadence sessions show up in Health, and Eva gets real heart-rate/energy data. Native is also the
platform for a future **food / meal logging** section that works with Eva (not in this project).
Michael isn't distributing the app yet, but anyone with an Apple ID should be able to sign in and use
it. There is no allowlist.

## Goals

1. Feature parity with today's web app in a native iOS app: Today (readiness, day context, delay,
   fallback), Log (create/edit, past dates), History (streaks, heatmap, weekly summaries), Goals,
   Health/Vitals, Exercise library, Settings, Eva update banner, offline logging.
2. **Sign in with Apple, open to anyone**, backed by API-issued bearer tokens.
3. **Multi-user server:** every user's data is isolated; Michael's existing history carries over.
4. **First-run onboarding** collecting basic profile info, goals and constraints.
5. **Eva coaching per user, behind a flag**, on for Michael only to start.
6. HealthKit, all three directions:
   * **Vitals in:** weight, blood pressure, sleep read from Health into Vitals entries.
   * **Workouts in:** Health workouts pre-fill the day's session log (duration, HR, energy); user
     confirms.
   * **Sessions out:** logged Cadence sessions are written to Health as workouts.
7. Builds via **EAS**: first a **development build**, then **preview builds** (JS bundled, no Metro
   server), with **OTA updates** via EAS Update.
8. Retire the web frontend once the app is on the phone.

## Non-goals

* Android.
* Multiple accounts within the app (one signed-in account per device; switch by signing out).
* Apple Watch app / live workouts / WorkoutKit.
* Food / meal logging (future; the Health tab leaves room for it).
* HealthKit background delivery (sync on app open/foreground).
* App Store release (production profile configured, not used).
* Any coaching logic inside Cadence for non-coached users (they get the seed routine).
* Admin UI. Toggling a user's Eva flag is done server-side (CLI/script or SQL).

## Anti-goals

* Breaking or changing Eva's current calls (`PUT /api/routine`, `PATCH /api/goals`, `GET /api/state`
  with the Eva bearer key). Eva must keep working unchanged against Michael's account.
* Changing Jester: no new item types, no schema changes to `cadence_event`.
* Sending non-coached users' data to Jester/Eva.
* One user ever seeing or affecting another user's data.
* HealthKit silently overwriting things the user typed.
* Duplicate workouts in Apple Health.
* Losing a log because the phone was offline.

## Constraints

* Backend: Python 3.12 / FastAPI / SQLAlchemy (SQLite) / `uv`, on exe.dev VM `cadence-fitness`
  (`https://cadence-fitness.exe.xyz`). Migrations are done at startup (`create_all()` + idempotent
  column/table migration).
* EAS project: `84568026-91d2-4613-8943-7c5e399732df`.
* Paid Apple Developer account is active. HealthKit needs a custom dev client (not Expo Go).
* The model already anticipates HealthKit: `SessionLog.source`, `SessionLog.health_metrics`,
  `HealthEntry.source`.

## Approaches chosen

* **Repo shape:** same repo, new `mobile/` next to `backend/`.
* **Native toolchain:** Expo + EAS (dev build → preview builds, EAS Update).
* **Sign-in:** Sign in with Apple.
* **Eva in a multi-user world:** per-user, flag-gated (`eva_coached`, on for Michael only).
* **HealthKit library:** `@kingstinct/react-native-healthkit`.

## Design

### 1. Users and multi-tenancy (backend)

* `users`: `user_id` (uuid PK), `apple_sub` (unique, nullable), `email`, `display_name`,
  `units_weight` (`kg|lb`), `units_distance` (`km|mi`), `timezone` (IANA), `onboarded_at`,
  `eva_coached` (default false), `created_at`. (Implementation adds `is_owner` to mark the migrated
  owner record so Eva's default target does not depend on email.)
* `user_id` on `routines`, `session_logs`, `session_delays`, `health_entries`, `outbox_events`.
  `Goals` is one row **per user** (`user_id` unique).
* Uniqueness is per-user: `health_entries` unique per `(user_id, entry_date)`; routine
  `is_current`/`version` per user; one session log per `(user_id, session_date)`.
* Every query filters by the current user. `require_user` returns a `User`; services take `user_id`.
* **Migration:** at startup, ownerless rows are assigned to an "owner" user (email `OWNER_EMAIL`,
  `eva_coached = true`, onboarded). On first Apple sign-in, a token email matching `OWNER_EMAIL`
  claims the owner record. Idempotent; tested against a Phase-1-shaped DB.
* **New users** get a copy of the seed routine and default goals.
* "Today" is computed in the user's `timezone` (client-date parameter remains).

### 2. Auth: Sign in with Apple + bearer tokens

* `POST /api/auth/apple` `{ identity_token, full_name? }`: verify against Apple's JWKS (cached; iss
  `https://appleid.apple.com`, aud `APPLE_BUNDLE_ID`, exp). Find by `apple_sub` → else claim owner by
  `OWNER_EMAIL` → else create a user. Issue an opaque token (≥32 bytes), store only its SHA-256 in
  `api_tokens`. Return `{ token, user }`. Lifetime 180 days, sliding (extended at most daily).
* `require_user` accepts `Authorization: Bearer <api token>`; while the web app exists it also accepts
  the session cookie (mapped to the owner).
* Eva's key is matched exactly before token lookup.
* `POST /api/auth/logout` revokes the presented token. `GET /api/auth/me` returns the user.
* `POST /api/auth/dev-login` (only with `DEV_AUTH_BYPASS`) returns a bearer token for a dev user
  (optionally a fresh one).
* `/api/auth/apple` is rate limited per IP.

### 3. Profile and onboarding

* `GET/PATCH /api/me/profile` (display name, units, timezone).
* `POST /api/me/onboarding` `{ display_name, units_weight, units_distance, timezone, goals[1..3],
  constraints }`; constraints `{ days_per_week: 1..7, minutes_per_session, equipment:
  none|dumbbells|gym, protect: string[] }` merged into existing constraint keys.
* App flow: Name → Units → Goals → Constraints → Connect Apple Health (skippable).
* Non-coached users run the seed routine.

### 4. Eva API scoping

* Eva endpoints keep their paths and key; optional `user_id` query param, **default = owner**.
* Eva may only act on `eva_coached` users (403 otherwise).
* `/api/exercises` readable by Eva or any signed-in user.

### 5. Jester / outbox

* Outbox rows carry `user_id`; only `eva_coached` users' events are enqueued.
* Payloads add `user_id` inside `data`. No change to the `cadence_event` item type.
* `docs/cadence-event-contract.md` updated.

### 6. HealthKit data in (backend)

* `POST /api/vitals/import` `[{ entry_date, weight_kg?, systolic?, diastolic?, sleep_minutes? }]`.
  **Manual wins**: a HealthKit value is written only if the stored field is null or was last set by
  HealthKit (`HealthEntry.field_sources`). `source = healthkit` only if every set field came from
  HealthKit. `health_logged` only for changed days.
* `LogCreateIn` gains `health_metrics`, `source`, `healthkit_workout_id`; `SessionLog` gains
  `healthkit_workout_id`; `PATCH /api/sessions/{log_id}` accepts `healthkit_workout_id`.
* The API stays metric; the app converts.

### 7. Mobile app (`mobile/`)

Expo SDK, TypeScript, expo-router. Sign-in → Onboarding → tabs Today, History, Health, Library,
Settings; Log is a stack screen. TanStack Query; bearer token in `expo-secure-store`; 401 → sign-in.
Sign-out clears cache, offline queue and HealthKit anchors. `EXPO_PUBLIC_API_URL`. NativeWind.
Exercise SVGs bundled via `react-native-svg`. Offline queue in AsyncStorage flushed on reconnect /
foreground. Bundle ID `com.ascii27.cadence`.

### 8. HealthKit in the app

* Read: body mass, blood pressure, sleep, workouts, heart rate, active energy, height, DOB, sex.
  Write: workouts, active energy.
* Sync on launch / foreground (debounced ≥10 min) + "Sync with Health" in Settings.
* **Vitals in:** 14 days first, then since last sync; latest weight and BP per day, asleep minutes for
  the night ending that morning.
* **Workouts in:** excluding this app's own; "Use workout from Health" on the Log screen.
* **Sessions out:** after a `completed`/`partial` save not linked to a workout, and only if Health has
  no workout from another source that date; type mapping run→running, strength→functional strength,
  mobility→flexibility; end = now (today) or 12:00 local (past); PATCH the log with the UUID; edits
  delete and rewrite.
* **Activity in (ASC-73):** steps, walking+running distance, Apple exercise minutes, active energy
  (per-day statistics, so iPhone + Watch aren't double counted), stand hours, and workouts from other
  apps. Same sync window as vitals; each day is replaced in `activity_days`. Permission version bump
  re-asks once so existing users grant the new types. Sync failures are stored and shown on Today
  and in Settings (no silent swallowing); a failed sync isn't debounced.
  * **Counts:** a planned day with no typed log is credited `partial` for streaks and adherence when
    Health has a workout ≥10 min or steps ≥ the user's step goal (`users.step_goal`, default 10k,
    0 = off, set in Settings). Typed logs always win; rest-day activity is shown but never credited.
  * **Shows:** Today (activity card; on an unlogged planned day a "Did this instead?" prompt opens Log
    with that workout pre-linked — still confirm-first), History (ringed heatmap cells, day totals).
  * **All other readings:** every quantity in `mobile/src/lib/healthkit/catalog.ts` (activity,
    heart incl. resting/walking HR + VO₂ max, body measurements, blood glucose, nutrition, mobility,
    audio) plus sleep stages and mindful minutes are read as per-day statistics and stored in
    `health_metrics` (one row per user/date/key; `POST /api/health-metrics/import`, `GET
    /api/health-metrics?start&end&metric=…`, `GET /api/health-metrics/{date}`). New readings are a
    catalog line + `PERMISSIONS_VERSION` bump, no schema change. Shown raw on the Health tab.
    Types newer than the device's iOS aren't requested.
  * **Eva:** not yet. No outbox event; `/api/state` stays logs-only, so Eva's adherence can differ
    from the app's streak until a follow-up adds an `activity_logged` kind (needs a Jester
    `cadence_event` change).

### 9. Builds

`eas.json` profiles development / preview / production; `expo-updates` with fingerprint runtime
version; HealthKit + Sign in with Apple entitlements via config plugins.

### 10. Retiring the web app

Own final PR after the preview build is in use.

### 11. Testing

Backend pytest (Apple JWT, owner claim, tokens, tenant isolation, migration, Eva scoping, outbox,
onboarding, vitals merge, logs with metrics). Mobile jest-expo (offline queue, HealthKit mapping,
units, 401, onboarding gating).

## Delivery order

1. Backend multi-user + auth + Eva scoping.
2. Mobile scaffold, EAS, sign-in, onboarding, dev build.
3. Screen parity + offline + units → preview build.
4. Backend HealthKit endpoints + app HealthKit flows.
5. Web retirement.
