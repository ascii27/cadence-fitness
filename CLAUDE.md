# Cadence Fitness — repo guide

Single-user, goal-driven fitness app. FastAPI + SQLAlchemy (SQLite) backend serves a
React + TS + Vite SPA. An external AI coach, **Eva** (on the Hermes system), retunes the
routine; Cadence holds no coaching logic itself — it persists data and reports events.

## Commands
- Backend tests: `cd backend && uv run pytest`
- Frontend tests: `cd frontend && npm test` — build/typecheck: `npm run build`
- Local dev: backend `DEV_AUTH_BYPASS=true ALLOWED_EMAILS=you@example.com EVA_APP_KEY=dev-eva uv run uvicorn app.main:app --reload` (:8000); frontend `npm run dev` (:5173, proxies `/api` → :8000)
- Deploy to prod: `deploy/deploy.sh` (builds SPA → bundles into `backend/static` → rsync to the exe.dev VM → systemd restart → healthcheck). Prod: `https://cadence-fitness.exe.xyz`. The VM's `~/cadence/.env` and `cadence.db` are preserved across deploys; new tables auto-create on startup (`create_all` in `main.py` lifespan).

## Events → Hermes-Jester → Eva (IMPORTANT)

Cadence emits domain events through a durable outbox (`backend/app/services/outbox.py`) to
a **Hermes-Jester** queue, which the **Eva** agent consumes. All events are delivered as a
single Jester **item type: `cadence_event`** (constant `JESTER_ITEM_TYPE` in `outbox.py`).
Each item is an envelope `{event_type, occurred_at, data}`; `event_type` distinguishes the
kind (`workout_logged | milestone | routine_reverted | session_delayed |
session_delay_reverted | health_logged`).

**Two sources of truth that must stay in sync:**
1. `docs/cadence-event-contract.md` — the consumer guide written *for Eva* (field meanings,
   how to react). This is the canonical copy.
2. The Jester **`cadence_event` item type** on the running instance — its `documentation`
   field is what Eva actually reads (via `GET /api/discover`), and its `schema` validates
   every submitted item (a mismatch → the item is rejected `422` and never reaches Eva).

**When you add or change an event kind, you MUST update all of:**
- the payload builder + `outbox.enqueue(...)` call in `outbox.py`,
- `docs/cadence-event-contract.md` (add the kind + the envelope enum line),
- the Jester item type — push the updated `documentation` (from the contract doc) **and**
  the `schema` (add the new value to the `event_type` enum).

### Updating the Jester item type
Hermes-Jester is a separate repo (`~/dev/hermes-jester`; management API documented in its
`docs/managing-item-types.md`). Type management needs an **admin-scoped** key.
- Base URL + admin key live in the prod VM's env: `JESTER_BASE_URL` and `JESTER_ADMIN_KEY`
  in `/home/exedev/cadence/.env` on `cadence-fitness.exe.xyz`. Run admin curls **on the VM**
  so the key isn't exposed: `ssh cadence-fitness.exe.xyz`, then `set -a; . /home/exedev/cadence/.env; set +a`.
- Inspect: `GET $JESTER_BASE_URL/api/types/cadence_event` (or `/api/discover`).
- Update (partial; send only changed fields): `PUT $JESTER_BASE_URL/api/types/cadence_event`
  with `{description?, documentation?, schema?}`, bearer `$JESTER_ADMIN_KEY`. `name` is immutable.

**Schema gotchas (learned the hard way):**
- Keep `occurred_at` a plain `{"type":"string"}` — Cadence sends naive UTC timestamps
  *without* a `Z`/offset (e.g. `2026-07-11T07:30:00.123456`), so `format:"date-time"` would
  reject every event.
- Keep `data` a permissive `{"type":"object"}` — its shape varies per `event_type`; put the
  per-kind field meanings in `documentation`, not in a rigid schema, so no valid item is rejected.
- The `event_type` enum must list **every** kind, or unlisted kinds get rejected `422`.

## Specs
Design docs live in `docs/superpowers/specs/` (one dated file per feature). Phase 1 design of
record: `docs/superpowers/specs/2026-06-28-cadence-phase1-design.md`.
