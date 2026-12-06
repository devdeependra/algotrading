# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Read `docs/PROJECT_SPEC.md` in full before starting any phase. It is the source
of truth; this file only orients you.

## Current state

**Phases 1 to 4 built locally (2026-12-06), execution not started.** Express 5
API with users, roles and approval; per-user broker accounts with
adapter-declared credential forms; Dhan and demo adapters behind the
`BrokerAdapter` interface with a contract suite; instruments table seeded
from Dhan's CSV; RSI-divergence strategy engine with fixtures; backtester;
algo configs (stock + strategy + params + broker account + schedule); stdlib
minute scheduler writing `runs`; signals with unread state; React UI for all
of it. 194 backend tests. Repo on GitHub (`devdeependra/algotrading`) with CI.

Still open: the Phase 2 and 3 live gates need a Dhan account with TOTP and
the Data API plan; hosting decision (spec §11 #6); deployment before the
Phase 4 five-day gate; notifications beyond the UI (spec §11 #2).

**Regulatory model (spec §4):** members may attach their own broker accounts
and receive signals. Nobody's algo places an order unless the owner's
`execution_enabled` is true, which only the superadmin sets, and the order
path does not exist before Phase 5. Do not widen this.

The superadmin is whichever account matches `SUPERADMIN_EMAIL`.
`ENABLE_DEMO_BROKER=true` registers the demo adapter (synthetic candles) so
everything can be exercised without a real broker; it refuses to load in
production.

Local Postgres is the `navodaya-postgres` Docker container from the sibling
project, with a dedicated `algotrading` role and `algotrading` /
`algotrading_test` databases. If connections hang, the container is probably
paused: `docker unpause navodaya-postgres`. If it is gone entirely, recreate
it on its surviving volume with `docker compose up -d postgres` in
`../navodaya-network`.

## What this is

A multi-broker algorithmic trading platform for Indian markets. PoC scope: RSI
divergence signals on a single stock (Bajaj Housing Finance, NSE: BAJAJHFL),
with order placement added in later phases.

**The defining design constraint: broker-agnostic from day one.** Dhan and Kotak
Neo are the first two adapters. More will follow (Zerodha, Angel One, Fyers,
Upstox) and crypto venues (Delta Exchange) later. No broker-specific type, field
name, or assumption may leak outside its adapter directory.

## Stack

- Node.js 22, TypeScript (strict), ESM
- Express for the API
- PostgreSQL 16 — **no TimescaleDB**. Not needed at PoC volume and unavailable
  on RDS. Do not add it.
- React + Vite for the UI
- `decimal.js` for all money/quantity arithmetic (named import:
  `import { Decimal } from 'decimal.js'`; the default import does not
  type-check under NodeNext). Scheduling is a stdlib minute ticker.
- Deployed as a single always-on instance (Oracle Cloud ARM or AWS Lightsail)

## Hard rules

1. **Never place a live order before Phase 6 is complete and signed off.**
   Until then the system is read-only. There is no "just to test it" exception.
   The order-placement code path does not exist before Phase 5.
2. **Never log, print, or return a credential** — PINs, TOTP secrets, API
   secrets, access tokens. Redact in error paths and exception messages too.
   Credentials must never appear in a stack trace. `BrokerError.raw` can carry
   them — scrub before logging.
3. **No secrets in the repo.** No `.env`, no credentials in fixtures or tests.
4. **Prices and quantities are never JavaScript floats.** Use `decimal.js`
   throughout. Float arithmetic on money is a bug, not a style choice.
5. **Do not invent broker API details.** If an endpoint, field name, parameter,
   or auth step is not recorded as VERIFIED in `docs/brokers/<broker>.md`, stop
   and ask. Kotak Neo is currently UNVERIFIED in its entirety. Dhan is verified
   for auth, profile, static IP, instruments, historical data, market quote,
   rate limits and error codes; orders, postback, portfolio and sandbox are
   still listed as "Not yet verified" in `docs/brokers/dhan.md`.
6. **Ask before adding a dependency.** Prefer the standard library.
7. **Every broker API call goes through an adapter.** No `fetch` to a broker
   host from `src/strategy/`, `src/scheduler/`, or `src/api/`. A
   `switch (brokerId)` anywhere outside `src/brokers/` is a design failure —
   branch on `capabilities` instead.

## Working style

- Question-first. Before writing code for a phase, confirm the approach in
  conversation. Do not produce a large implementation unprompted.
- Each phase has acceptance criteria in the spec (§10). Do not begin phase N+1
  until phase N meets them.
- Tests alongside the code, not after. The strategy engine especially must be
  tested against hand-built fixtures with known-correct answers (spec §7.6).
- Small commits, conventional commit messages.

## Commands

```bash
npm run dev          # API with hot reload (tsx watch)
npm run dev:ui       # Vite dev server, proxies /api to :3001
npm test             # vitest, whole suite; DB tests run if TEST_DATABASE_URL is set
npx vitest run src/crypto/envelope.test.ts   # single file
npx vitest run -t "round-trips"              # single test by name
npm run typecheck    # tsc --noEmit for API and UI
npm run lint         # eslint flat config, typescript-eslint
npm run migrate      # apply pending SQL migrations
npm run migrate:new <name>   # scaffold src/db/migrations/<ts>_<name>.sql
npm run build && npm start   # compiled API serving ui/dist
npm run keygen       # fresh base64 key for MASTER_KEY / SESSION_SECRET
npx vitest run src/api/platform.test.ts      # HTTP tests for brokers/algos/signals
```

Conventions the scaffold established:
- ESM with `NodeNext` resolution: relative imports end in `.js` even in `.ts`.
- `.env` is read by `src/config/dotenv.ts` (stdlib, no dotenv package) and
  validated by `loadConfig()`, which fails fast and names variables without
  echoing values.
- Migrations are forward-only `.sql` files applied in their own transaction;
  there is no down migration.
- Routes take their dependencies (`UserRepository`, `AuditLogRepository`,
  `checkDb`) as arguments so API tests run against the fakes in `src/test/`
  with no database.
- Authorization decisions live in `src/api/authz.ts` as pure functions with
  their own tests. Routes call them; they never embed role checks inline.
- The error middleware returns `{ error }` and logs only the error name and
  message, never request bodies or raw broker payloads.

## Architecture

The dependency direction is the architecture. Everything points at the adapter
interface; nothing points at a specific broker.

```
api / ui  ──►  scheduler  ──►  brokers (BrokerAdapter)  ──►  dhan | kotak-neo
                   │
                   └──►  strategy (pure: Candle[] in, Signal out)
```

- **`src/brokers/`** (spec §5) — `BrokerAdapter` interface, `BrokerCapabilities`
  model, canonical domain types (`Instrument`, `Candle`, `Quote`, `Order`...),
  `BrokerError` taxonomy, and the registry. Adapters translate their broker's
  field names and errors into these; nothing outside sees the broker's own
  shapes. `Instrument.brokerRefs` maps our stable internal id to each broker's
  identifier. Adding a broker = one doc, one adapter dir, one registry line,
  contract tests pass — nothing else changes.
- **`src/strategy/`** (spec §7) — pure functions, zero I/O, no clock reads, no
  broker types. Wilder's RSI (not SMA), fractal pivots, regular divergence
  (hidden behind a flag, off). Pivots confirm `pivotRight` bars late; signals
  carry `barsLagged` so the UI shows it. Too few candles throws
  `InsufficientDataError`, never a silent NEUTRAL. Strategies register in
  `registry.ts` with a parameter schema the UI renders; `backtest.ts` replays
  one over candles with directional forward-return statistics. Fixtures in
  `fixtures/` are generated by `fixtures/generate.ts`, which refuses to write
  a fixture that disagrees with its expectation.
- **`src/scheduler/`** (spec §9) — `calendar.ts` (IST, market hours, NSE
  holiday seed), `runner.ts` (one evaluation of one config: candles through
  the account's adapter, strategy, signal persisted once per `signal.key`),
  `scheduler.ts` (minute ticker, due-slot check, once per slot, market-closed
  and overlap skips as `runs` rows). Token renewal is `SessionManager`'s job:
  headless accounts renew silently, others yield `SKIPPED_NO_TOKEN`.
- **`src/brokers/sessionManager.ts`** — the only code that sees plaintext
  credentials or tokens. Ciphertexts are bound to the account id via the
  envelope's context string.
- **`src/execution/`** (spec §10, Phase 5+) — does not exist until Phase 5.
  Position state machine FLAT → PENDING_ENTRY → LONG → PENDING_EXIT → FLAT.
- **`src/crypto/`** (spec §8.1) — AES-256-GCM envelope encryption; master key
  outside the repo. Holds PIN + TOTP secret together, i.e. the full 2FA.
- **`src/db/`** (spec §8) — migrations and repositories. No market data is
  stored; candles are fetched per run and discarded.
- **`docs/brokers/<id>.md`** — per-broker VERIFIED API notes. The gate for
  writing any adapter code.
- **API routes** (`src/api/routes/`): `brokers.ts` (brokers, broker accounts,
  test connection), `instruments.ts` (search, admin sync), `algos.ts`
  (strategies, algo CRUD, run now, backtest, run history), `signals.ts`
  (alerts, unread count, acknowledge), `admin.ts` (users, execution flag).
  Ownership checks go through `canActFor` in `authz.ts`: self, or an admin
  acting for a member, or the superadmin for anyone.

## Context worth knowing

- Market: NSE, 09:15–15:30 IST, Mon–Fri, exchange holidays apply. All
  timestamps stored UTC; all session logic in IST.
- **Regulatory: orders go to the operator's own account only.** Placing orders
  in other people's accounts makes us an algo provider requiring exchange
  empanelment under SEBI's framework, and NSE requires a provider's algos to
  run on the broker's servers. Members get signals. Flag any requirement that
  drifts toward executing for them.
- Broker auth tokens expire daily at every Indian broker. This is an exchange
  2FA mandate, not a broker limitation. Brokers differ in whether renewal can be
  automated; the adapter abstracts over that difference. On Dhan, use
  `generateAccessToken` with TOTP each morning; `RenewToken` is a dead end.
- Static IP is needed only for order placement (Phase 5+), not for data.
- An order-placement timeout does not mean the order failed. Query by client
  tag before retrying — that is how duplicate positions happen.
- The RSI divergence logic is roughly 200 lines. The machinery that stops it
  doing something expensive while nobody is watching is most of the project.
  Weight effort accordingly.
- Spec §11 lists open decisions with the phase each blocks; §12 lists known
  pitfalls. Check both before starting a phase.

## Session bookkeeping

`last_work.md` (history, newest first) and `reminders.md` (upcoming work) live
at the repo root. Read `last_work.md` at the start of a session; update both at
the end of meaningful work.
