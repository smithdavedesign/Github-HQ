<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

---

## The big picture

This repo is one part of a larger system (goal: products people use and pay for, near-zero owner overhead, little financial risk). Read [docs/system-overview.md](docs/system-overview.md) first, or load the `portfolio-context` skill. Live context: MCP server `repohq` (`get_system_overview`, `search_context`) or `npm run context -- search "<query>"`. If you change how a part of the system works, update `docs/system-overview.md` in the same PR.

## Logging

Anything that runs on a schedule or in the background logs to the shared system log ([docs/logging.md](docs/logging.md)):
- `emitEvent` in TypeScript, `lib/events.js` in idea-factory, `~/ai-stack/bin/emit-event` from the shell.
- Log what happened or failed, not quiet runs.
- `status: "fail"` alerts Slack #team-agents.

## Architecture

- **Framework**: Next.js App Router (server components + server actions). No pages/ directory.
- **Database**: Neon Postgres via Drizzle ORM. Schema in `src/lib/db/schema.ts`.
- **Auth**: Auth.js v5 (NextAuth) with DrizzleAdapter. Session strategy is `database` — no JWTs.
- **Styling**: Tailwind + shadcn/ui (`src/components/ui/`). Do NOT import from `shadcn/tailwind.css` — it does not exist.
- **AI**: Multi-provider LLM adapter in `src/lib/ai/adapter.ts`. Always go through `getLLMAdapter(userId)`. It's $0 by default: OpenRouter's free models or Gemini's free tier; Claude and GPT-4o (billed per call) only with `LLM_ALLOW_PAID=1` (`src/lib/ai/providers.ts`).

## Critical conventions

### Server actions (`'use server'` files)
- Never re-export a non-async value from a `'use server'` file — Next.js throws at build time.
- All exports from `'use server'` files must be async functions.

### Encryption
- `githubToken`, `llmKeys` and `stripeApiKey` are AES-256-GCM encrypted via `src/lib/crypto-utils.ts`.
- **Always** call `encrypt()` before writing these to the DB.
- **Always** call `decrypt()` before passing to external clients (Octokit, Anthropic SDK, etc.).
- `ENCRYPTION_KEY` must be a 64-char hex string. Generate: `openssl rand -hex 32`.
- `decrypt()` is backwards-compatible: values without the `enc:` prefix are returned as-is.

### Database
- All schema changes go in `src/lib/db/schema.ts`. Run `npm run db:push` to apply.
- Use `dbOp()` guard in server actions to wrap Drizzle calls.
- Never do N+1 queries — pre-fetch and use a Map.

### GitHub sync
- `syncSingleRepo` accepts `GithubRepoInput` (typed interface in `src/lib/github/sync.ts`) — not `any`.
- Callers that build stub objects must satisfy that interface.

### Cron jobs
- launchd on the owner's Mac is the canonical trigger: commit 57d2725 took the schedules out of `.github/workflows/cron-*.yml` to save Actions minutes, so those workflows are manual (`workflow_dispatch`) only. When the Mac is off, nothing syncs; the stale-data banner (`src/lib/health/freshness.ts`) and the morning report's System health block flag it.
- Vercel cron (`vercel.json`) is fallback only. Do not add duplicate schedules for the same route.
- All cron routes are guarded by `verifyCronSecret()`.

### Server-only modules
- `'use server'` only on files whose exports are browser-callable actions that derive the user from the session.
- Functions that take a `userId` (cron, webhooks, internal helpers) live in modules starting with `import 'server-only'`, never in a `'use server'` file (e.g. `src/lib/agents/factory-queue.ts`).

### Agent execution
- The factory (`factory/`) is the only thing that writes code (roadmap Phase 81, `docs/agent-hq-migration-prd.md`). The app never runs agents: it inserts an `agent_requests` row and adds a BullMQ job (`src/lib/agents/factory-queue.ts`); the worker (`factory/worker.ts`, on the owner's Mac) runs it.
- Neon is the source of truth, Redis only wakes the worker. A failed enqueue leaves the row `queued` and the worker reconciles it, so never treat Redis as the record.
- Factory code imported by the app (`factory/lib/queue.ts`, `factory/factory.config.json`) must not import `server-only` or touch Redis at module load: `next build` runs without `REDIS_URL`.
- **Who merges:** everything merges itself on the owner's repos (his call: autonomy 2026-10-12, interactive sessions too since 2026-10-13, "full send").
  - The factory merges its own PRs once every check is green and nothing objected, and reverts a merge that turns the base branch red (`factory/lib/automerge.ts`, config `autonomy`, the reconcile step in `factory/run.ts`).
  - The factory never merges a PR touching `factory/`, `.github/workflows/` or `src/lib/agents/model-router.ts`: an autonomous agent doesn't rewrite its own rules.
  - Nor one touching a high-stakes path (`autonomy.highStakesPatterns`: schema and migrations, sign-in, payments, env files, secrets): the owner reviews those first (review by stakes, 2026-12-20, [docs/anti-slop.md](docs/anti-slop.md)). Every factory PR carries the `agent-written` label.
  - An interactive session (you, now) opens a PR so CI runs, merges it yourself once every check is green (`gh pr merge --merge`), then does the deploy step (`bash factory/bin/install-launchd.sh` for factory code; Vercel deploys the app). The owner reviews afterwards, not before. Never force-push or delete.

### E2E tests
- `npm run test:e2e` runs the suite against a **throwaway Neon branch** of production (`scripts/e2e-branch.sh`): created for the run, deleted after it, app on port 3100, `REDIS_URL` empty so nothing reaches the real queue, and the signed-in e2e user owns the factory so owner-only specs run. Needs the Neon CLI logged in. Pass spec paths after `--`.
- `npm run test:e2e:local` runs the same suite against a **fresh local Postgres** (`scripts/e2e-local.ts`; `docker compose --profile flow up -d flow-postgres` first). The database holds one owner and nothing else, the app gets dummy keys, and every provider key is blanked. CI runs it on every PR (the "Browser tests (e2e)" check), so agents merge only after the browser tests pass. Specs that need real synced data (repos, PRs, history) skip there with `test.skip(LOCAL_DB, LOCAL_DB_REASON)` (`tests/e2e/helpers/disposable-db.ts`) and still run on a Neon branch. A new spec should seed its own data so it runs in CI.
- `npm run test:e2e:prod-db` is the old behaviour (`.env.local`'s DATABASE_URL, which is production). Avoid it: specs that overwrite or delete shared rows skip there (`test.skip(!DISPOSABLE_DB, …)`, `tests/e2e/helpers/disposable-db.ts`), and never queue runnable work from it, since the owner's real worker would run it.

### Flow tests (`tests/flow`, see its README)
- The Agent HQ flow end to end on a throwaway local Postgres + Redis with the real worker: `docker compose --profile flow up -d`, then `npm run test:flow` and `npm run test:flow:e2e`. CI runs both. Run them after changing the queue, the worker, request outcomes, the status API or the Agents page.
- They never read `.env.local`. `FACTORY_WORKER_CHILD` (the scripted stand-in for run.ts) exists for them only.

## Worker bootstrap (agent / CI worktrees)

**Before running any check or making any fix, the agent MUST install dependencies.**
A fresh agent worktree is a bare git clone — there are no `node_modules`. (The factory
sandbox installs them itself before its harness runs.)
Skipping this step means `tsc`, `eslint`, `vitest`, and `next build` are all unavailable
and any health or fix task will silently fail.

A universal bootstrap script is included at the repo root:

```bash
# Step 1 — bootstrap (detects stack, installs deps, verifies toolchain)
bash bootstrap.sh

# Step 2 — now run checks / make fixes
npm run typecheck
npm run lint
npm test
```

`bootstrap.sh` handles npm / yarn / pnpm / bun / Python / Ruby / Go / Rust — it
detects the right package manager from lockfiles and exits non-zero on failure.

If `bootstrap.sh` fails, **stop and report** rather than proceeding with missing tooling.

## Build & test commands

```
npm run typecheck   # must pass
npm run lint        # must pass (--max-warnings=0)
npm test            # vitest unit tests
npm run build       # next build — MUST pass before shipping
npm run dead-code   # knip unused exports
```

### Environment variables required for `npm run build`

`next build` evaluates edge-runtime bundles at build time.  If the following
variables are absent the build will fail with a database or auth error:

| Variable | Purpose | Dummy value safe for CI |
|---|---|---|
| `DATABASE_URL` | Neon Postgres connection string | any non-empty string |
| `AUTH_SECRET` | Auth.js session signing | any 32-char string |
| `GITHUB_CLIENT_ID` | GitHub OAuth | any string |
| `GITHUB_CLIENT_SECRET` | GitHub OAuth | any string |
| `CRON_SECRET` | Cron route guard | any string |
| `ENCRYPTION_KEY` | AES-256 key (must be 64 hex chars) | `0000…0001` (64 chars) |
| `NEXT_PUBLIC_APP_URL` | Redirect URLs | `http://localhost:3000` |

`REDIS_URL` (the factory queue) is **not** needed to build: nothing connects to Redis at
build time, and without it requests still queue in Neon.

The GitHub Actions `build` job in `.github/workflows/ci.yml` already injects all
of these as dummy values.  **Vercel preview deployments** must also have these set
under _Project → Settings → Environment Variables_ (target: Preview + Production).
Without them, Vercel's preview build will fail on edge routes that import `@/lib/db`.

## Hard rules

- Do not store tokens or API keys in plaintext — use `encrypt()`.
- Do not skip `npm run build` — the CI `build` job gates every push.
- Do not add `'use client'` to server action files.
- Do not add new cron schedules without checking for existing duplicates.

### Owning the code (2026-12-20)
- You own this codebase and will keep building on it: reuse existing code and libraries before writing new ones, refactor when new work doesn't fit, and delete code your change makes dead.
- A mistake that shows up twice becomes a check (lint rule, test, hook) and a line in [GUARDRAILS.md](GUARDRAILS.md).
- Say when an agent wrote it: PRs an agent opens carry the `agent-written` label.
