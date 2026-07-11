# Vitals — Daily Health Tracker

## Summary

Cadence tracks **workouts** per day (`SessionLog`). This feature adds a parallel **daily vitals log** — weight, blood pressure, sleep quality, and sleep length — that the user fills in every day, independent of whether a workout happened. It surfaces as a new **"Health"** bottom-nav tab with a per-day entry form and a recent-values list. A food tracker will be added to this same area later, so the design leaves room to grow.

Vitals are logged every day (including rest days, when no `SessionLog` exists), so they get their **own date-keyed table** rather than riding on `SessionLog.health_metrics`.

## Requirements

- Log, on any day (default today), all optional so partial days work:
  - **Weight** in **kilograms** (decimal).
  - **Blood pressure**: systolic, diastolic, and optional pulse (integers).
  - **Sleep length**: hours + minutes (stored as total minutes).
  - **Sleep quality**: 1–5 (stars).
  - **Notes** (free text).
- One entry per day, editable (upsert keyed by date).
- Each save emits a `health_logged` outbox event to the Eva coach.
- A recent-values list (last ~14 days). No charts yet.

## Decisions

- **kg** for weight (user is metric here).
- Dedicated **"Health"** bottom-nav tab / page (not a Today card). Food tracker lands here later.
- Sleep length = **hours + minutes** steppers → `sleep_minutes`; quality = existing **`StarRating`** (1–5).
- **Emit outbox events** on save, like Delay/fallback.
- **Naming:** the existing `routers/health.py` owns `GET /api/health` (healthcheck). New backend code uses the **`vitals`** namespace (`/api/vitals`, `HealthEntry` model, `health_entries` table); the user-facing tab is labelled **"Health"**. Paths don't collide.
- All metric fields nullable; a day with only a weigh-in is valid.

## Architecture

### 1. Data model — `backend/app/models.py`
New table `HealthEntry` (`health_entries`), following `SessionLog`/`SessionDelay` conventions (`_uuid` PK, `utcnow` naive timestamps, `YYYY-MM-DD` string date, `source` field):

- `entry_id` (PK, `_uuid`)
- `entry_date` (String, **unique**, indexed) — one entry per day
- `weight_kg` (Float, nullable)
- `systolic`, `diastolic`, `pulse` (Integer, nullable)
- `sleep_minutes` (Integer, nullable) — total; UI splits h+m
- `sleep_quality` (Integer, nullable) — 1..5
- `notes` (Text, nullable)
- `source` (String, default `"manual"`) — `manual | healthkit`
- `created_at`, `updated_at` (DateTime, `default=utcnow`, `updated_at` uses `onupdate=utcnow`)

Add `Float` to the sqlalchemy import. The new table is created by `create_all()` in the `main.py` lifespan — **no `ensure_columns` entry** (that is only for columns added to already-deployed tables).

### 2. Service — `backend/app/services/vitals.py`
Mirrors `services/delays.py` (dedicated exception, flush-don't-commit; routers own the commit):
- `VitalsValidationError(Exception)`
- `get_entry(db, entry_date) -> HealthEntry | None`
- `upsert_entry(db, entry_date, data: dict) -> HealthEntry` — find-or-create by `entry_date`, set provided keys, bump `updated_at`, `db.flush()`.
- `recent_entries(db, limit=14) -> list[HealthEntry]` — `entry_date` desc.

### 3. Schemas — `backend/app/schemas.py`
- `HealthEntryIn` — all fields `Optional`, Pydantic `Field` range bounds: `weight_kg` 20–400, `systolic` 60–260, `diastolic` 40–160, `pulse` 30–220, `sleep_minutes` 0–1440, `sleep_quality` 1–5, `notes` free text.
- `HealthEntryOut` — `model_config = {"from_attributes": True}`; `entry_date` + all metric fields + `source` + `updated_at`. Frontend derives h/m from `sleep_minutes`.

### 4. API — `backend/app/routers/vitals.py`
`APIRouter(prefix="/api/vitals", tags=["vitals"])`, all routes `Depends(require_user)` + `Depends(get_db)`:
- `GET /api/vitals/{entry_date}` → `HealthEntryOut | None` (200 + `null` when absent).
- `PUT /api/vitals/{entry_date}` (`HealthEntryIn`) → validate date → `vitals.upsert_entry` → `outbox.enqueue(db, "health_logged", outbox.health_logged_payload(entry))` → `db.commit()` → `HealthEntryOut`.
- `GET /api/vitals?limit=14` → `list[HealthEntryOut]`.
Invalid date → `HTTPException(400)`. Register in `main.py` via `include_router`.

### 5. Outbox event — `backend/app/services/outbox.py` + `docs/cadence-event-contract.md`
`health_logged_payload(entry) -> dict`: `entry_date`, `weight_kg`, `systolic`, `diastolic`, `pulse`, `sleep_minutes`, `sleep_quality`, `source`. Document the `health_logged` event in the contract doc.

### 6. Frontend
- `lib/types.ts`: `HealthEntry` interface + `HealthEntryInput` for the PUT body.
- `lib/queries.ts`: `useVitals(date)` (key `["vitals", date]`), `useRecentVitals(limit)` (key `["vitals-recent"]`), `useSaveVitals()` mutation → `api.put(\`/api/vitals/${date}\`, body)`, `onSuccess` invalidates both keys. Offline: same try/enqueue pattern as `useLogWorkout` — extend `offlineQueue` with a `"vitals"` kind and `sendQueued` to `PUT /api/vitals/{date}`.
- `pages/HealthPage.tsx`: page shell; defaults to `todayISO()`; renders `VitalsForm` (remounted per date via `key`) + `RecentVitals`. Tapping a recent row loads that date.
- `components/VitalsForm.tsx`: weight numeric input; systolic/diastolic/pulse numeric inputs; sleep hours + minutes `Stepper`s → `sleep_minutes`; `StarRating` for quality; notes `textarea`; save pill (Saving…/Saved), inline `text-rose` error, offline enqueue.
- `components/RecentVitals.tsx`: compact last-14 list using `.card`/`.eyebrow`/`.tnum`. No charts.
- `App.tsx`: add `{ to: "/health", label: "Health", end: false }` to `NAV` + `<Route path="/health" element={<HealthPage />} />`.

## Error handling
- Out-of-range values rejected by Pydantic → 422. Invalid date string → 400.
- Offline save enqueues to IndexedDB and reports "Saved offline"; flushed by `useOfflineSync`.
- Empty submit (no fields set) is allowed (creates/updates an entry with nulls) — harmless; keeps the form forgiving.

## Testing
- Backend: `test_vitals.py` (service upsert/get/recent, partial fields); `test_vitals_api.py` (GET null, PUT upsert + edit, list, range validation 422, `health_logged` outbox enqueued).
- Frontend: `VitalsForm.test.tsx` (render/edit/submit, sleep h+m ↔ minutes); `queries.test.tsx` (save invalidates vitals keys).

## Edge cases
- Same-day second save → upsert updates the row (no duplicate); `updated_at` bumps.
- Timezone: client passes its local `YYYY-MM-DD` (via `todayISO()`), matching the session-log convention.
- Sleep 0h 0m stored as `sleep_minutes = 0` (distinct from null/untouched).

## Out of scope
Charts/trend lines, HealthKit/Apple Health import, reminders/notifications, multiple BP readings per day, and the **food tracker** (a later feature extending this Health area).
