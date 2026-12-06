# Reminders

## Blocking
- [ ] Hosting decision: Oracle Cloud ARM vs AWS Lightsail (spec §11 #6). Needed
      before deploy and before setting the Dhan static IP (locks 7 days).
- [ ] Deployment deferred, but it must land before Phase 4: that gate needs
      five unattended trading days on an always-on host.
- [ ] Reject or delete `smoke-member@example.com` once the approval demo is
      done.
- [ ] Add React Router when pages outgrow `ui/src/router.ts` (new dependency,
      ask first).
- [ ] Get the Dhan account (TOTP enabled for API, Data API plan) and run the
      Phase 2/3 live gates: 200 real BAJAJHFL daily candles, overnight
      unattended renewal, a hand-checked divergence. Confirm the historical
      `timestamp` unit and intraday `toDate` inclusivity on that first call
      and record both in `docs/brokers/dhan.md`.
- [ ] Decide notifications (spec §11 #2): UI only today. Telegram or email
      would be a new integration; ask first.
- [ ] Regulatory route: signals-only for members today. Empanelment as an
      algo provider is a business decision with real cost (see conversation
      of 2026-11-23); nothing in code should move until it is taken.

## Phase 2-4 follow-ups
- [ ] Exclude `src/strategy/fixtures/generate.ts` from `tsconfig.build.json`
      (harmless in `dist/`, just noise).
- [ ] Refresh `NSE_HOLIDAYS_SEED` each December from the NSE circular, or add
      an admin endpoint to edit `market_holidays`.
- [ ] BSE series letters accepted by the Dhan instrument parser (A, B, T, X,
      XT, M, MT) are an interpretation; confirm against a BSE-listed quote.
- [ ] Scheduler fires at most once per slot per process; a restart inside a
      slot re-fires it (harmless thanks to signal keys, but a `runs` row is
      written twice). Persist the last-fired slot if that ever matters.
- [ ] `lookbackWindow` over-fetches by ~1.6x calendar days to cover weekends
      and holidays; tighten once real candle counts are observed.
- [ ] Rate limit `/api/algos/:id/backtest` and `/run` per user (each is a
      broker data call).

## Phase 1 follow-ups
- [ ] After any UI change, run `npm run build --workspace ui` so port 3001
      serves the current bundle. It only serves the last build; use :5173
      for live development.
- [ ] Rate-limit `/api/auth/login` and `/api/auth/register` (stdlib, in-memory
      is fine for a single instance).
- [ ] Decide on `helmet` and a structured logger (`pino`) — both are new
      dependencies, ask first. Logger must redact credential fields.
- [ ] Node 22.5.1 locally pins Vite to 6.x; upgrading Node to ≥22.12 allows
      Vite 8 and the current `@vitejs/plugin-react`.
- [ ] Docker Desktop paused `navodaya-postgres`; if it keeps happening,
      consider a native Postgres 16 or a dedicated container for this project.

## Patterns worth borrowing from navodaya-network (already in place or cheap)
- Refuse to start in production with missing/default secrets — done via
  `loadConfig()`.
- One global error handler, no stacks to clients — done.
- Conventional Commits, snake_case plural tables, validate at the boundary,
  audit-log sensitive actions (spec §8 `audit_log` table, Phase 4).
- CI order: `npm ci`, typecheck, lint, test, advisory `npm audit`.
- Not copying: turbo, NestJS DI, TypeORM `synchronize`, Redis/OpenSearch,
  jest.

## Before Phase 2
- [ ] Verify and record in `docs/brokers/dhan.md`: historical-data endpoint,
      instrument list / `securityId`, market-quote shape, rate limits, error
      code catalogue.
- [ ] Lint rule enforcing hard rule 7 (no `fetch` to broker hosts outside
      `src/brokers/`).

## Before Phase 4
- [ ] Candle interval: daily vs intraday (spec §11 #1).
- [ ] Notification channel: email / Telegram / UI only (spec §11 #2).

## Before Phase 5
- [ ] Document Dhan sandbox (base URL, credential flow, differences).
- [ ] Verify Dhan orders endpoint, order/product types, client-tag field.
- [ ] Position sizing, exit rules, intraday vs positional (spec §11 #3–5).

## Phase 9
- [ ] Verify Kotak Neo API end to end; fill `docs/brokers/kotak-neo.md`.
