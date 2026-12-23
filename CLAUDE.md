# CLAUDE.md

Cadence: Michael's fitness, health and food tracker. FastAPI + SQLite backend (`backend/`), React SPA (`frontend/`), Expo iOS app (`mobile/`). README.md has the architecture, configuration and API.

## Checks

```bash
uv run --directory backend pytest
npm --prefix frontend test
npm --prefix frontend run lint
npm --prefix frontend run build
(cd backend && uvx ruff@0.17.8 check .)
(cd mobile && npx eslint . && npm run typecheck && npx jest --ci)
```

CI runs these on every PR.

## Deploying to exe.dev

The app runs on the exe.dev VM `cadence-fitness` at <https://cadence-fitness.exe.xyz>. Michael reviews every change there, not in the diff. There is one VM, and it is also what he uses day to day.

**Deploying is your job, not Michael's.** At the deploy stage (in Agent Works, when your branch gets the repo's deploy slot), deploy your branch yourself, run the checks, and confirm it landed. Never offer to deploy, ask whether to, or ask Michael to run it.

**Which changes need it:**

- **Deploy:** anything that runs on the VM: `backend/`, `frontend/`, `deploy/`.
- **No deploy:** changes only to `mobile/` (ships through Expo), `docs/`, `scripts/`, `README.md`, `CLAUDE.md`, or tests.

**Steps**, from your worktree:

```bash
git fetch origin
git merge-base --is-ancestor origin/main HEAD
uv run --directory backend pytest
npm --prefix frontend test
./deploy/deploy.sh
```

- The ancestor check must succeed; if it doesn't, rebase on `origin/main` first. The deploy rsyncs your **local working tree**, so a branch behind `main` rolls back other people's merged work, and uncommitted edits go up too: deploy from a clean tree.
- `deploy.sh` builds the SPA, bundles it into `backend/static/`, rsyncs the backend to the VM (keeping its `.env`, `cadence.db` and `meal_photos`), installs the systemd unit, `uv sync`s, restarts `cadence.service`, and curls `/api/health`. It needs SSH to `cadence-fitness.exe.xyz` (Michael's key). It ends with `==> Deployed: https://cadence-fitness.exe.xyz`; a non-zero exit is a failed deploy.

**Confirm it landed:**

```bash
curl -fsS https://cadence-fitness.exe.xyz/api/health
ssh cadence-fitness.exe.xyz systemctl is-active cadence.service
```

Both must succeed. Then check the change itself where you can (an API route, the SPA's built assets), and report the URL Michael should open for it. For logs: `ssh cadence-fitness.exe.xyz journalctl -u cadence.service -n 100`.
