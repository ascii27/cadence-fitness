# Delay — design spec

**Date:** 2026-07-04
**Status:** Approved for implementation
**Related:** `2026-06-28-cadence-phase1-design.md`, `docs/cadence-event-contract.md`

## Summary

"Delay" lets the user push a whole day's planned session forward exactly one
day. The source day becomes rest; the target day (source + 1) takes the moved
session and loses whatever it had planned. A delay can be undone, and each dated
session occurrence can be delayed at most once (no chaining). Delaying emits a
`session_delayed` event to Jester/Hermes; undoing emits `session_delay_reverted`.

## Requirements

1. **Unit:** the whole day's session (Cadence has one session per day, derived
   from the routine; there is no per-exercise scheduling).
2. **Effect:** delaying day `D`'s session →
   - `D` (source) becomes **rest**.
   - `D+1` (target) shows the moved session; its originally-planned session is
     **negated/discarded**. No cascade — only two days change.
3. **Once per dated occurrence, no chaining:** a specific date can be delayed at
   most once. A session that is itself the result of a delay cannot be delayed
   again. (Next week's same-weekday session is a fresh occurrence.)
4. **Eligibility:** offered on **today and future** days only, when the session
   is a real workout (not rest), not yet logged, and not already involved in an
   active delay.
5. **Streak:** the source day is **excused** — treated like rest, no penalty.
   The workout counts when completed on the new day.
6. **Undo:** a delay is reversible. Undo restores both days to their normal
   derived plan and frees the once-per-occurrence allowance.
7. **Jester:** emit `session_delayed` on delay and `session_delay_reverted` on
   undo, via the existing `cadence_event` outbox path.

## Decisions (resolved during brainstorming)

- **Confirmation step** before delaying (it silently clears the target day's
  plan). Kept.
- **Delaying onto a rest day is allowed** — the moved workout lands on the rest
  day and the streak counts it (via `extra_planned` dates).
- **Undo is `DELETE /api/sessions/delay/{delay_id}`.**

## Architecture

Cadence derives each day's session on read from the routine
(`derive_session(routine, weekday, readiness)`); there is no stored per-day
plan. A delay is a date-specific override layered on top of that derivation.
Delays are stored as first-class records and consulted during derivation and
streak math. This preserves the existing "derive on read" model.

### 1. Data model — `SessionDelay` (new table)

| field | type | purpose |
|---|---|---|
| `delay_id` | str PK (uuid) | identity; used for undo |
| `from_date` | str `YYYY-MM-DD`, indexed | moved-from day (`D`) |
| `to_date` | str `YYYY-MM-DD`, indexed | moved-to day (`D+1`) |
| `session_type` | str | snapshot of the moved session's type |
| `label` | str \| null | snapshot of the moved session's label |
| `negated_type` | str \| null | snapshot of what the target day lost |
| `negated_label` | str \| null | snapshot of the target's lost label |
| `created_at` | datetime | audit |
| `reverted_at` | datetime \| null | `NULL` = active |
| `routine_version` | int \| null | provenance |

**Invariant:** at most one **active** (`reverted_at IS NULL`) delay may touch any
given date, whether as `from_date` or `to_date`. Enforced by the eligibility
check at creation time (not a DB constraint, since soft-deleted rows share dates).

Snapshots (`session_type`/`label`/`negated_*`) exist for the Jester payload and
audit history. Live display re-derives from the routine (below), so a routine
change after a delay is reflected in the UI; the snapshot preserves what was
true at delay time for the event stream.

### 2. Delays service — `app/services/delays.py`

Pure functions over the DB session, mirroring `derive.py`/`streaks.py` style.

- `active_delays(db) -> list[SessionDelay]` — `reverted_at IS NULL`.
- `by_source(db)` / `by_target(db)` — dicts keyed by `from_date` / `to_date` for
  active delays.
- `resolve_day(db, d, routine, readiness) -> tuple[DerivedSession, DelayInfo | None]`:
  - if an active delay has `to_date == d`: return `derive_session(routine,
    day_of_week_for(from_date), readiness)` (the moved session, with full
    exercise detail) and `DelayInfo(direction="incoming", ...)`.
  - elif an active delay has `from_date == d`: return a **rest** `DerivedSession`
    and `DelayInfo(direction="away", ...)`.
  - else: return `derive_session(routine, day_of_week_for(d), readiness)` and
    `None`.
- `can_delay(db, d, today, has_log, routine) -> bool`:
  `d >= today` **and** the normally-derived session for `d` is not rest **and**
  neither `d` nor `d+1` is in an active delay **and** `not has_log`.
- `create_delay(db, d, routine, readiness) -> SessionDelay`: re-checks
  eligibility (raising `DelayNotAllowed` with a reason otherwise), snapshots the
  moved session (from `d`'s weekday) and the negated session (from `d+1`'s
  weekday), inserts the row, returns it. Does **not** commit (caller owns the txn
  so the outbox enqueue is atomic with it).
- `revert_delay(db, delay_id) -> SessionDelay`: sets `reverted_at = utcnow()`;
  raises `DelayNotFound` if missing or already reverted. Does not commit.
- Streak helpers:
  - `excused_dates(db) -> set[str]` — active `from_date`s.
  - `extra_planned_dates(db) -> set[str]` — active `to_date`s.

`DelayInfo` is a small dataclass/dict: `{delay_id, direction, from_date, to_date}`.

### 3. Derive integration — `_build_day`

`_build_day(db, d, today=None)` calls `delays.resolve_day` for the session and
sets two new `TodayOut` fields:

- `can_delay: bool` — from `delays.can_delay(...)`.
- `delay: DelayInfoOut | null` — present when `d` is a source or target of an
  active delay.

`DelayInfoOut` schema: `{delay_id: str, direction: "away" | "incoming",
from_date: str, to_date: str}`.

When `delay.direction == "away"`, `session.is_rest` is `True` (source emptied).
When `"incoming"`, `session` is the moved session.

### 4. Streak integration — `streaks.py`

Add optional keyword args to the three date-walking functions:

```
compute_current_streak(planned, statuses, today, *, excused=frozenset(), extra_planned=frozenset())
compute_longest_streak(planned, statuses, start, today, *, excused=..., extra_planned=...)
weekly_summary(planned, statuses, today, weeks=12, *, excused=..., extra_planned=...)
```

Per-date rule inside each walk:

```
iso_d = iso(d); dow = weekday(d)
planned_here = (dow in planned or iso_d in extra_planned) and iso_d not in excused
```

Use `planned_here` where the code currently tests `dow in planned`. Net effect:
a delayed source date is skipped (excused, no penalty); a workout moved onto a
rest date still counts. Existing callers that pass no delay sets are unchanged.

`sessions._current_streak` and the adherence router build the sets from
`delays.excused_dates(db)` / `delays.extra_planned_dates(db)` and pass them
through.

### 5. API — `app/routers/sessions.py`

- `POST /api/sessions/delay` — body `{ session_date: str }`.
  - Parse date; load routine and any existing log for the date.
  - `delays.create_delay(...)` inside a transaction; on `DelayNotAllowed` return
    **409** with `detail` describing the reason (rest day / past / already
    logged / already delayed / target occupied).
  - `outbox.enqueue(db, "session_delayed", outbox.session_delayed_payload(delay))`.
  - `db.commit()`.
  - Return the source day's `TodayOut` (now rest, with `delay` populated).
- `DELETE /api/sessions/delay/{delay_id}` — undo.
  - `delays.revert_delay(...)`; `DelayNotFound` → **404**.
  - `outbox.enqueue(db, "session_delay_reverted", outbox.session_delay_reverted_payload(delay))`.
  - `db.commit()`.
  - Return the restored source day's `TodayOut`.

New request schema `DelayIn { session_date: str }` in `schemas.py`.

### 6. Jester events — `app/services/outbox.py`

Two new `event_type`s carried on the existing `cadence_event` item type. No
Jester item-type re-registration is needed. Payload builders:

- `session_delayed_payload(delay)`:
  `{delay_id, from_date, to_date, from_day_of_week, to_day_of_week,
    moved_session_type, moved_label, negated_session_type, negated_label,
    routine_version}`.
- `session_delay_reverted_payload(delay)`:
  `{delay_id, from_date, to_date, reverted_at}`.

Enqueued in the same transaction as the DB change, delivered by the existing
outbox worker with retry/backoff.

**External dependency:** this extends the `event_type` set in
`docs/cadence-event-contract.md` §9 (currently `workout_logged | milestone |
routine_reverted`). Hermes must recognize `session_delayed` and
`session_delay_reverted`. The contract doc is updated as part of this work; the
Hermes-side handling is out of scope for this repo but noted for coordination.

### 7. Frontend

- `types.ts`: add `DelayInfo { delay_id; direction: "away" | "incoming";
  from_date: string; to_date: string }`; extend `TodayResponse` with
  `can_delay: boolean` and `delay: DelayInfo | null`.
- `queries.ts`:
  - `useDelay()` — `POST /api/sessions/delay { session_date }`.
  - `useUndelay()` — `DELETE /api/sessions/delay/{delay_id}`.
  - Both `onSuccess` invalidate `["today"]`, `["day"]`, `["history"]`,
    `["adherence"]`.
- `TodayPage` / `SessionCard`:
  - **Eligible** (`can_delay`): a "Delay to tomorrow →" action. Tapping opens a
    small confirm dialog naming the moved session and the target day's cleared
    plan ("Moves your Run to Friday and clears Friday's Strength — you can
    undo"). Confirm → `useDelay`.
  - **Source day** (`delay.direction == "away"`): rest card + "Delayed to
    {weekday}" badge + **Undo** (`useUndelay(delay.delay_id)`).
  - **Target day** (`delay.direction == "incoming"`): the moved session + "Moved
    from {weekday}" badge + **Undo**.
  - Delay is surfaced through the existing `TodayPage` day view, which already
    supports today + future via `DayNav`.

## Error handling

- Ineligible delay → `409` with a human-readable `detail`; the frontend surfaces
  it inline and leaves the plan unchanged.
- Undo of a missing/already-reverted delay → `404`.
- Outbox delivery failures are handled by the existing retry/backoff worker; the
  DB change is already committed and durable.
- Concurrency: eligibility is re-checked inside `create_delay` before insert, so
  a double-submit yields one delay and a `409` for the loser.

## Testing

**Backend**
- `delays` service: create → source rest + target moved; snapshots correct;
  eligibility rejections (rest day, past date, already logged, source already in
  a delay, target already in a delay, chaining an incoming session); revert
  restores both days and frees the allowance.
- Streak: a delayed source date does not break the streak; a workout moved onto
  a rest date counts; `weekly_summary` planned/completed reflect the override.
- Endpoints: `POST` happy path + each `409` reason; `DELETE` happy path + `404`;
  outbox rows enqueued with the right `event_type` and payload for both actions.
- `_build_day`: `can_delay` and `delay` fields correct for normal / source /
  target / rest / logged days.

**Frontend**
- `useDelay` / `useUndelay` invalidate `["today"]`, `["day"]`, `["history"]`,
  `["adherence"]`.
- `TodayPage` renders the eligible action, the "away" (rest + delayed-to) state,
  and the "incoming" (moved + moved-from) state, and wires Undo.

## Edge cases

- **Target is a rest day:** allowed; moved workout lands there and counts
  (`extra_planned`).
- **Chaining:** blocked — the target/source already belongs to an active delay.
- **Routine change after delay:** live display re-derives from the current
  routine by weekday; the event-stream snapshot preserves delay-time values.
- **Readiness on the target day:** the moved session is derived with the target
  date's readiness, consistent with current `_build_day` behavior.
- **Logging a source (now-rest) day:** the UI doesn't offer logging on rest;
  a direct API log on a `from_date` is possible but out of scope and low-risk.

## Out of scope

- Backups / DB durability improvements (tracked separately).
- Hermes-side handling of the new events (coordination noted; not in this repo).
- Per-exercise delays, multi-day delays, or cascading reschedules.
