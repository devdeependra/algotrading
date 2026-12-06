# Algotrading

Multi-broker algorithmic trading platform for Indian markets. PoC: RSI
divergence signals on BAJAJHFL (NSE), broker-agnostic from day one.

Read `docs/PROJECT_SPEC.md` before changing anything.

## Setup

Requires Node 22+ and PostgreSQL 16.

```bash
npm install
cp .env.example .env
npm run keygen            # paste output into MASTER_KEY in .env
npm run keygen            # paste output into SESSION_SECRET in .env
# set DATABASE_URL to a dedicated database owned by a dedicated role
npm run migrate
npm run dev               # API on http://localhost:3001
npm run dev:ui            # UI on http://localhost:5173, proxies /api to 3001
```

Set `TEST_DATABASE_URL` in `.env` to a **scratch** database to run the
migration tests. Those tests drop and recreate the `public` schema.

With `ENABLE_DEMO_BROKER=true` (the default in `.env.example`) a demo broker
with synthetic candles is available, so you can add a broker account, search a
stock, create an algo, backtest it and see signals without any real broker.
Sign in as the superadmin, open Brokers, add a "Demo" account, then Algos.

## What it does today

- Users with roles and an approval queue; audit log of every change.
- Broker accounts per user; credential forms come from each adapter's declared
  auth modes (Dhan: TOTP headless, or a pasted daily token). Credentials and
  tokens are envelope-encrypted and never shown again.
- Instrument search over a table seeded from Dhan's public instrument list.
- Algos: a strategy (RSI divergence) with parameters, on a stock, through one
  of your broker accounts, on a daily or intraday schedule.
- Backtest: replays the strategy over recent candles with per-signal forward
  returns and win rates.
- Scheduler runs enabled algos in IST market hours, records every run, and
  raises a signal once per new divergence. Signals show in the UI.
- No order placement. That is a later phase and gated per user.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | API with hot reload |
| `npm run dev:ui` | Vite dev server |
| `npm test` | Vitest, whole suite |
| `npx vitest run src/crypto/envelope.test.ts` | One file |
| `npx vitest run -t "round-trips"` | Tests matching a name |
| `npm run typecheck` | `tsc --noEmit` for API and UI |
| `npm run lint` | ESLint |
| `npm run migrate` | Apply pending migrations |
| `npm run migrate:status` | Show applied and pending |
| `npm run migrate:new <name>` | Scaffold a migration file |
| `npm run build` | Compile API to `dist/` and UI to `ui/dist/` |
| `npm start` | Run the compiled API, serving `ui/dist/` |
| `npm run keygen` | Print a fresh 32-byte base64 key |

## Layout

See `CLAUDE.md` for the architecture summary and `docs/PROJECT_SPEC.md` §5
onward for the design. Per-broker API notes live in `docs/brokers/`.
