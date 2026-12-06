# Last work

## 2026-12-06 — Phases 2 to 4 built: brokers, strategy, backtest, algos, scheduler, signals, UI

**Done**
- `src/brokers/`: `BrokerAdapter` (no trading methods until Phase 5),
  capabilities with adapter-declared auth modes, canonical types, `BrokerError`
  taxonomy, registry, token bucket, `normalizeCandles`, `SessionManager`
  (envelope-encrypted credentials and tokens bound to the account id,
  renew-if-expired for headless modes). Dhan adapter (TOTP from stdlib, token
  mode, profile, CSV instrument parser, daily and intraday candles with 90-day
  chunking, quote, full error-code mapping) tested with a fake fetch. Demo
  adapter with deterministic synthetic candles. Shared contract suite.
- `src/strategy/`: Wilder RSI, fractal pivots, regular and hidden divergence,
  `StrategyDefinition` registry with parameter schemas, seven JSON fixtures
  with a generator that verifies them, backtester with directional forward
  returns.
- DB migration `20261206000003`: `execution_enabled` on users,
  `broker_accounts`, `broker_sessions`, `instruments`,
  `instrument_broker_refs`, `strategy_configs`, `runs`, `signals`,
  `market_holidays`. Repositories plus in-memory fakes for all.
- API: `/brokers`, `/broker-accounts` (+test, admin acting for members),
  `/instruments` (+admin sync), `/strategies`, `/algos` (+run, backtest,
  runs), `/signals` (+unread-count, ack), `PATCH /admin/users/:id/execution`.
  `canActFor` / `canSetExecution` in authz.
- Scheduler: IST calendar with the NSE 2026 holiday seed (from circular
  FAOP71777), runner with overlap guard and signal de-duplication, minute
  ticker with daily and intraday schedules. Wired in `src/index.ts` behind
  `SCHEDULER_ENABLED`; demo instruments seeded on first start.
- UI (fork): Brokers, Algos, Backtest, Signals pages, dashboard, execution
  toggle and instrument sync on the admin page.
- Port moved to 3001. Postgres container had been removed; recreated on the
  surviving volume. Docs: spec §4/§8/§9/§10, CLAUDE.md, README, Dhan notes.

**Decisions taken on the user's behalf (defaults, revisit if wrong)**
- Members: signals only; execution per-user flag off by default, superadmin
  sets it. Admins may manage members' broker accounts and algos.
- Instrument universe: NSE and BSE cash equities.
- Dhan keeps a pasted-token mode alongside TOTP.
- Scheduler is a stdlib ticker, not node-cron (dependency rule, determinism).

**Current state**
- 194 backend tests green, typecheck and lint clean. Smoke through the demo
  broker via curl: account → test → search → algo → backtest → run → signals.

**Next step**
- Review the UI in the browser at :5173, then commit the UI and push.
- Get the Dhan account and run the live gates (see reminders).
- Hosting + deployment before the Phase 4 five-day gate.

## 2026-11-23 — Dhan verification for Phase 2; stale UI build fixed

**Done**
- Rebuilt `ui/dist`; port 3000 had been serving the Phase 1 bundle. Added a
  reminder to rebuild after UI changes. Dev happens on :5173.
- Verified from official Dhan docs and the live instrument CSV: historical
  data (daily + intraday), instruments CSV columns, market quote, rate-limit
  table, trading and data error catalogues, enums. Recorded in
  `docs/brokers/dhan.md`; CLAUDE.md hard rule 5 and spec §6.1 updated.
  BAJAJHFL NSE_EQ = securityId 25270.
- Superadmin password reset on request (one-off script, deleted).

**Current state**
- Phase 1 and 1b complete and pushed. Phase 2 approach proposed to the user,
  awaiting sign-off before code (question-first rule).

**Next step**
- On sign-off: `src/brokers/` types + capabilities + BrokerError + registry +
  contract suite, then `src/brokers/dhan/` (TOTP, auth, instruments, candles),
  migrations for broker_accounts / broker_sessions / instruments /
  instrument_broker_refs, Broker settings page in the UI.
- Need from user: whether a Dhan account with TOTP + Data API plan exists
  (required for the Phase 2 gate, not for building against fixtures).

## 2026-11-20 (evening) — Phase 1b: roles, approval workflow, admin panel

**Done**
- Migration `20261120000002`: `role`, `status`, `approved_by`, `approved_at`,
  `updated_at` on `users`; new `audit_log` table.
- `SUPERADMIN_EMAIL` config. Registration with that email → superadmin +
  active; all others → pending member. `src/users/ensureSuperadmin.ts` runs
  at startup to re-bind if the email changes (and did so for the real
  account, which had registered before the migration).
- `src/api/authz.ts`: pure `canLogIn` / `canManage` rules, fully unit tested.
- Middleware `requireAuth` (blocks suspended/rejected), `requireActive`,
  `requireRole`. Routes: `POST /api/auth/password`, `GET /api/admin/users`,
  `POST /api/admin/users/:id/{approve,reject,suspend,reinstate}`,
  `PATCH /api/admin/users/:id/role`. Every transition writes `audit_log`.
- UI: tiny path router (`ui/src/router.ts`), layout with nav, pages Home
  (pending notice vs dashboard), Profile (change password), Admin Users
  (pending queue + all users with actions). No React Router yet.
- 47 tests passing. Typecheck + lint clean. Pushed to GitHub with CI.
- Smoke: a throwaway `smoke-member@example.com` was registered and left
  **pending** so the user can approve/reject it from the UI.

**Next step**
- User tries the approval in the UI, then confirms Phase 2 approach
  (BrokerAdapter interface, capability model, Dhan adapter) before code.

## 2026-11-20 (later) — Run, CI, repo, Phase 1b proposal

**Done**
- Ran the app: API on :3000 (`npm run dev`), UI on :5173 (`npm run dev:ui`).
  Verified health through the Vite proxy and the rendered sign-in page.
- Added `.github/workflows/ci.yml` (npm ci, typecheck, lint, test with a
  Postgres 16 service, build, advisory audit). Committed.
- Set `origin` to `git@github.com:devdeependra/algotrading.git`. Push failed
  because the repo does not exist yet; `gh` is not installed.
- User asked for roles + approval workflow + admin panel before Phase 2.
  Proposed as Phase 1b; awaiting confirmation on the open choices.

**Next step**
- User creates the GitHub repo (or installs/logs in `gh`), then push.
- Confirm Phase 1b design, then implement.

## 2026-11-20 — Phase 1 scaffold

**Done**
- `git init` on `main`. Commits are the author's own; no AI attribution.
- Root `package.json` with npm workspaces (`ui/`), strict ESM `tsconfig`,
  ESLint flat config, Vitest.
- `src/config/`: stdlib `.env` loader and `loadConfig()` with fail-fast
  validation that never echoes values.
- `src/crypto/`: AES-256-GCM envelope encryption with optional context AAD,
  scrypt password hashing, `npm run keygen`.
- `src/db/`: `pg` pool, forward-only SQL migration runner with
  `schema_migrations`, `users` migration, `PgUserRepository`.
- `src/api/`: Express 5 app factory, `GET /api/health`, register / login /
  logout / me with HMAC-signed HttpOnly session cookies, SPA static serving.
- `ui/`: Vite + React 19 shell showing health and a sign-in / register form.
- 34 tests passing (31 unit, 3 against Postgres). Typecheck and lint clean.
- Smoke-tested the compiled server: health 200, register 201, me 200, UI 200.
- Local DB: `algotrading` role + `algotrading` / `algotrading_test` databases on
  the `navodaya-postgres` Docker container (it was paused; unpaused it).
  `.env` written with fresh keys. Not committed.
- Surveyed `../navodaya-network` for reusable patterns; it is a NestJS/turbo
  monorepo by a different author. Takeaways recorded in `reminders.md`.

**Current state**
- Phase 1 gate partially met: register, login, health green **locally**.
  Remaining: CI workflow, GitHub remote, deploy to production host.

**Next step**
- Hosting decision (Oracle ARM vs Lightsail), then GitHub remote + CI, then
  deploy. After that, confirm Phase 2 approach (BrokerAdapter interface) in
  conversation before writing it.
