# `cadence_event` — Consumer Guide for Hermes / Eva

How Cadence emits events to Jester, and how the **Eva** agent (on Hermes) should interpret and act
on them. This is the consumer-facing companion to the producer contract in
`docs/superpowers/specs/2026-06-28-cadence-phase1-design.md` §9.

---

## 1. What this is

Cadence is a goal-driven fitness app. It has **no coaching logic of its own** — it surfaces a routine,
captures the user's workout outcomes, and reports them. Eva owns all tuning. These events are how Eva
*senses* what the user actually did so it can retune the routine and goals over time.

Every event is one Jester item of a **single type: `cadence_event`**. The specific kind is in the
`event_type` field. Eva should branch on `event_type`.

## 2. Delivery semantics (read this first)

- **Multi-user (ASC-60).** Cadence now has several accounts. Every event's `data` carries
  **`user_id`** — the Cadence account it is about. Only accounts with Eva coaching enabled
  (`eva_coached`; today only Michael's) emit events at all. Scope every dedupe key below by
  `user_id`, and pass the same `user_id` back on inbound calls (`?user_id=`; omitted = Michael).

- **At-least-once.** Cadence uses a durable outbox with retries (up to 5 attempts, exponential
  backoff). **Duplicates are possible.** Eva must handle events idempotently — dedupe on the natural
  key for each kind (below), don't append blindly.
- **Ordering is not guaranteed.** Use the `occurred_at` timestamp (ISO-8601) to order events, not
  arrival order.
- **Upsert, don't append, for `workout_logged`.** A given `log_id` can be re-sent with updated values
  if the user re-saves that day's log. Treat the latest `occurred_at` for a `log_id` as the current
  truth.
- **Timestamps** (`occurred_at`, `reverted_at`) are UTC, ISO-8601, currently **without** a `Z` suffix
  (e.g. `2026-06-28T17:22:00.123456`). `session_date` is the local **calendar date** of the session
  (`YYYY-MM-DD`) — use it for adherence/streak reasoning, not `occurred_at`.

## 3. Envelope

```json
{
  "event_type": "workout_logged | milestone | routine_reverted | session_delayed | session_delay_reverted | health_logged",
  "occurred_at": "2026-06-28T17:22:00.123456",
  "data": { /* kind-specific */ }
}
```

| field | meaning |
|---|---|
| `event_type` | which kind of event — branch on this |
| `occurred_at` | when Cadence emitted it (UTC); use for ordering/recency |
| `data` | kind-specific body, described per kind below |

---

## 3a. Pulling events: `GET /api/eva/changes` (ASC-74)

hermes polls Cadence instead of reading Jester (Jester is being retired; both run side by side
until the poller is proven). The outbox is the event log: every event above is one row, written in
the same transaction as the user action, never deleted.

```
GET https://cadence-fitness.exe.xyz/api/eva/changes?after=<seq>&limit=<n ≤ 200>
Authorization: Bearer {EVA_APP_KEY}

200 {
  "items": [ { "seq": 1042, "kind": "workout_logged", "occurred_at": "2026-11-29T07:12:00.123456Z", "data": { … } } ],
  "next": 1042,   // pass as `after` next time; equals `after` when nothing is new
  "more": false   // true → call again straight away
}
```

- `seq` is an integer that only goes up. Start at `after=0` for the full history. `limit`
  defaults to 200; larger values are capped at 200.
- `kind` is the `event_type` above; `data` is exactly the per-kind body in §4. `occurred_at` is
  UTC with a `Z` suffix.
- Only rows older than **60 seconds** are served, and only for accounts that are `eva_coached`.
- Dedupe on `seq` (it's unique). The per-kind natural keys in §4 still apply for upserts.
- **401** for a wrong or missing key. **503** when the server has no `EVA_APP_KEY` configured:
  every Eva route is then closed.

---

## 4. Event kinds

### 4.1 `workout_logged` — the user logged a session

**Fires:** every time the user saves a workout log (today or a back-dated entry). This is the primary
adherence signal and the most frequent event.

**Dedupe / upsert key:** `data.log_id` (one stable id per session date; later `occurred_at` wins).

```json
{
  "event_type": "workout_logged",
  "occurred_at": "2026-06-28T17:22:00.123456",
  "data": {
    "log_id": "8f3c1e2a-…",
    "session_type": "strength",
    "status": "completed",
    "session_date": "2026-06-28",
    "day_of_week": "saturday",
    "label": "Upper Body & Core",
    "duration_minutes": 16,
    "rounds_completed": 4,
    "rating": 4,
    "readiness": "great",
    "swap_reason": null,
    "day_context": "normal",
    "variant": "primary",
    "routine_version": 1,
    "source": "manual",
    "user_id": "3b0d…",
    "health_metrics": { "avg_hr_bpm": null, "max_hr_bpm": null, "active_energy_kcal": null, "hrv_ms": null }
  }
}
```

| field | type | how Eva should read it |
|---|---|---|
| `log_id` | string | dedupe/upsert key |
| `session_type` | `run`\|`strength`\|`mobility`\|`rest` | what kind of work was done. `mobility` usually means a joint-pain swap occurred |
| `status` | `completed`\|`partial`\|`missed`\|`swapped` | **adherence outcome.** `completed`/`partial` = credit; `missed` = the user skipped; `swapped` = substituted |
| `session_date` | `YYYY-MM-DD` | the day this counts for (use for streak/adherence windows) |
| `day_of_week` | string | lowercase weekday; cross-check against the planned routine |
| `label` | string\|null | human label of the planned session |
| `duration_minutes` | int\|null | actual minutes trained (0 on `missed`) |
| `rounds_completed` | int\|null | AMRAP rounds for strength sessions — a **load/progress** signal |
| `rating` | int\|null (1–5) | subjective session quality (RPE-ish, higher = felt better) |
| `readiness` | `great`\|`tired`\|`joint_pain`\|null | pre-workout self-report. **`joint_pain` is the key risk signal** |
| `swap_reason` | `joint_pain`\|`office_day`\|`tired`\|null | why the session was swapped, if it was |
| `day_context` | `normal`\|`office_day` | the user's day context. `office_day` = a disrupted/commute day where a minimum-viable **fallback** was offered |
| `variant` | `primary`\|`fallback`\|`swapped`\|null | which session was actually done: the planned one, the office-day fallback, or a joint-pain mobility swap. A `fallback` completion is stored as `status="partial"` — **constrained adherence, not a miss** |
| `routine_version` | int\|null | which routine version was active — tells Eva if its last change has "taken" |
| `source` | `manual`\|`healthkit` | `healthkit` when the log was pre-filled from an Apple Health workout |
| `user_id` | string | the Cadence account (see §2) |
| `health_metrics` | object | populated when the log is linked to an Apple Health workout (`avg_hr_bpm`, `max_hr_bpm`, `active_energy_kcal`, `hrv_ms`; any may be null); all-null otherwise |

**How Eva should act:**
- **Joint longevity is the binding constraint.** `readiness == "joint_pain"` or `swap_reason ==
  "joint_pain"` (often surfacing as a `mobility` session) is a strong signal to **reduce load /
  deload**, especially if it recurs. Protect the joints over progression.
- **Repeated `missed`/`partial`** → the plan may be too demanding or mistimed; consider lowering
  volume or moving sessions.
- **Sustained `completed` + high `rating` + rising `rounds_completed`** → headroom to progress (e.g.
  bump the long run, per the user's marathon-build goal).
- Combine with `routine_version`: if recent logs are all on the latest version and going well, the
  last change is working.

### 4.2 `milestone` — an adherence streak threshold was reached

**Fires:** when the user's current streak hits exactly **7, 14, or 30** consecutive planned days
completed/partially completed (rest days don't break the streak). Emitted alongside the
`workout_logged` that triggered it.

**Dedupe key:** (`data.streak_days`, `data.log_id`) — or `(streak_days, session_date)`.

```json
{
  "event_type": "milestone",
  "occurred_at": "2026-06-28T17:22:00.123456",
  "data": { "milestone_type": "streak", "streak_days": 7, "session_date": "2026-06-28", "log_id": "8f3c1e2a-…" }
}
```

| field | type | meaning |
|---|---|---|
| `milestone_type` | string | always `"streak"` in Phase 1 |
| `streak_days` | int | the streak length reached: `7`, `14`, or `30` |
| `session_date` | `YYYY-MM-DD` | the day the milestone was hit |
| `log_id` | string | the log that pushed the streak over the line |

**How Eva should act:** treat as a positive consistency signal. Reasonable response is to consider a
**progression** (the seed routine's own example reason was *"Increased long run after 3-week
adherence"*) — while still respecting the joint-longevity constraint. Also useful for
encouragement/acknowledgement back to the user.

### 4.3 `routine_reverted` — the user rejected an Eva routine change

**Fires:** when the user clicks **Revert** on a routine update Eva pushed (allowed within 7 days of the
update). This is **direct negative feedback on Eva's last change.**

**Dedupe key:** (`data.from_version`, `data.to_version`).

```json
{
  "event_type": "routine_reverted",
  "occurred_at": "2026-06-28T17:22:00.123456",
  "data": { "from_version": 4, "to_version": 3, "reverted_at": "2026-06-28T17:22:00.123456" }
}
```

| field | type | meaning |
|---|---|---|
| `from_version` | int | the version Eva had pushed and the user **rejected** |
| `to_version` | int | the version restored (now active) |
| `reverted_at` | string | when the revert happened (UTC ISO-8601) |

**How Eva should act:** this is important. The change in `from_version` was **unwanted**. Eva should
**not re-apply the same change**, and should treat it as a learning signal about the user's
preferences (e.g. they didn't want that added session or that volume jump). The active routine is now
`to_version`; reconcile internal state to that. Consider asking *why* before re-tuning in that
direction.

### 4.4 `session_delayed` — the user pushed a session back one day

**Fires:** when the user delays a day's planned session to the next day. The source day
(`from_date`) becomes rest; the target day (`to_date` = source + 1) takes the moved session and
loses whatever it had planned (`negated_*`). A given occurrence can be delayed only once.

**Dedupe key:** `data.delay_id`.

```json
{
  "event_type": "session_delayed",
  "occurred_at": "2026-07-04T09:00:00.123456",
  "data": {
    "delay_id": "1c2b3a4d-…",
    "from_date": "2026-07-02", "to_date": "2026-07-03",
    "from_day_of_week": "thursday", "to_day_of_week": "friday",
    "moved_session_type": "run", "moved_label": "Easy Run",
    "negated_session_type": "strength", "negated_label": "Lower Body & Core",
    "routine_version": 1
  }
}
```

| field | type | meaning |
|---|---|---|
| `delay_id` | string | stable id for this delay; matches a later `session_delay_reverted` |
| `from_date` / `to_date` | `YYYY-MM-DD` | the day emptied / the day that received the session |
| `from_day_of_week` / `to_day_of_week` | string | weekday names for convenience |
| `moved_session_type` / `moved_label` | string | the session that moved onto `to_date` |
| `negated_session_type` / `negated_label` | string \| null | what `to_date` had planned and lost |
| `routine_version` | int \| null | active routine version at delay time |

**How Eva should act:** a schedule adjustment, not a skip — the workout was moved, not missed, and the
source day is excused from the streak. Treat as a mild signal about timing/energy, not non-adherence.

### 4.5 `session_delay_reverted` — the user undid a delay

**Fires:** when the user undoes a delay. Both days return to their normal derived plan and the
once-per-occurrence allowance is freed.

**Dedupe key:** `data.delay_id` (pairs with the original `session_delayed`).

```json
{
  "event_type": "session_delay_reverted",
  "occurred_at": "2026-07-04T10:00:00.123456",
  "data": {
    "delay_id": "1c2b3a4d-…",
    "from_date": "2026-07-02", "to_date": "2026-07-03",
    "reverted_at": "2026-07-04T10:00:00.123456"
  }
}
```

**How Eva should act:** cancel any inference drawn from the matching `session_delayed` (`delay_id`);
the original plan is restored.

### 4.6 `health_logged` — the user recorded daily vitals

**Fires:** every time the user saves the daily health form (weight, blood pressure, and/or sleep).
Independent of workouts — fires on rest days too. All metric fields are optional, so a given event
may carry only some of them (e.g. a weigh-in with `sleep_minutes: null`).

**Dedupe / upsert key:** `data.entry_date` (one entry per calendar day; later `occurred_at` wins —
the user can re-save a day's vitals).

```json
{
  "event_type": "health_logged",
  "occurred_at": "2026-07-11T07:30:00.123456",
  "data": {
    "entry_date": "2026-07-11",
    "weight_kg": 80.9,
    "systolic": 118,
    "diastolic": 76,
    "pulse": 58,
    "sleep_minutes": 445,
    "sleep_quality": 4,
    "source": "manual",
    "user_id": "3b0d…"
  }
}
```

| field | type | how Eva should read it |
|---|---|---|
| `entry_date` | `YYYY-MM-DD` | the day these vitals are for; dedupe/upsert key |
| `weight_kg` | float \| null | body weight in kilograms |
| `systolic` / `diastolic` | int \| null | blood pressure (mmHg) |
| `pulse` | int \| null | resting pulse (bpm), if recorded on the BP cuff |
| `sleep_minutes` | int \| null | total sleep length in minutes (UI enters h+m) |
| `sleep_quality` | int \| null (1–5) | subjective sleep quality, higher = better |
| `source` | `manual`\|`healthkit` | `healthkit` only when every recorded value came from Apple Health; typed values always win over imported ones |
| `user_id` | string | the Cadence account (see §2) |

**How Eva should act:** treat as **recovery / readiness context**, not adherence. Poor or short sleep
(`sleep_minutes` low, `sleep_quality` low) alongside `readiness == "tired"` supports easing load;
weight and blood-pressure **trends** (not single readings) inform longer-term goal tuning. Any single
metric may be absent — never assume a full set.

---

## 5. How Eva acts back (inbound API)

Events are one direction (Cadence → Jester → Eva). To change anything, Eva calls the Cadence backend
directly at `https://cadence-fitness.exe.xyz`, authenticating with `Authorization: Bearer
{EVA_APP_KEY}`:

| call | effect |
|---|---|
| `PUT /api/routine` | Replace the routine (new version + `reason`). Auto-applies; user can revert within 7 days (→ may produce a `routine_reverted` event). |
| `PATCH /api/goals` | Update goals / constraints. |
| `GET /api/state` | **Catch-up / reconciliation.** Returns `routine_version`, `last_log_date`, and a 30-day adherence summary. Use this if events were missed or to confirm current state before acting. |

Every call takes an optional **`?user_id=<id>`** (from the event's `data.user_id`). Without it the
call targets the owner account (Michael), so existing calls behave exactly as before. A call for an
account without Eva coaching enabled returns **403**; an unknown id returns **404**. Goals written
during in-app onboarding include constraint keys `days_per_week`, `minutes_per_session`,
`equipment` (`none|dumbbells|gym`) and `protect` (joints to protect).

The `reason` string on `PUT /api/routine` is shown to the user in the app's "Eva adjusted your
routine" banner — write it for a human.

## 6. Quick handling checklist for Eva

1. Branch on `event_type`.
2. Dedupe on the kind's natural key (`log_id`; `streak_days`+`log_id`; `from_version`+`to_version`).
3. Order by `occurred_at`; for `workout_logged`, upsert by `log_id`.
4. Update the adherence/recovery model; weight `joint_pain` heavily (binding constraint).
5. On `routine_reverted`, suppress the rejected change and learn from it.
6. When unsure of current state (missed events, etc.), reconcile via `GET /api/state` before pushing
   a new `PUT /api/routine`.
