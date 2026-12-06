-- Phase 2-4: broker accounts, instruments, strategy configs, runs, signals.

-- Execution is a separate, superadmin-granted switch (spec §4). Off for
-- everyone until the operator decides on the regulatory route. The order
-- path (Phase 5) refuses any config whose owner lacks it.
ALTER TABLE users ADD COLUMN execution_enabled BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE broker_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  broker_id TEXT NOT NULL,
  label TEXT NOT NULL,
  auth_mode TEXT NOT NULL,
  -- Envelope-encrypted JSON of { mode, values }. Never selected into the API.
  encrypted_credentials TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'unverified'
    CHECK (status IN ('unverified', 'connected', 'error', 'disabled')),
  last_checked_at TIMESTAMPTZ,
  -- Error code + safe message only. Never a raw broker payload.
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, label)
);
CREATE INDEX broker_accounts_user_idx ON broker_accounts (user_id);

CREATE TABLE broker_sessions (
  broker_account_id UUID PRIMARY KEY REFERENCES broker_accounts (id) ON DELETE CASCADE,
  encrypted_access_token TEXT NOT NULL,
  obtained_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  -- Non-secret facts the adapter needs on later calls (client id, plan).
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE instruments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  symbol TEXT NOT NULL,
  exchange TEXT NOT NULL CHECK (exchange IN ('NSE', 'BSE', 'MCX', 'CRYPTO')),
  name TEXT NOT NULL,
  instrument_type TEXT NOT NULL CHECK (instrument_type IN ('EQ', 'FUT', 'OPT', 'CRYPTO')),
  tick_size NUMERIC(18, 6) NOT NULL,
  lot_size INTEGER NOT NULL,
  isin TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (exchange, symbol)
);
CREATE INDEX instruments_symbol_idx ON instruments (symbol text_pattern_ops);
CREATE INDEX instruments_name_idx ON instruments (lower(name) text_pattern_ops);

-- The brokerRefs map, normalised: one row per (instrument, broker).
CREATE TABLE instrument_broker_refs (
  instrument_id UUID NOT NULL REFERENCES instruments (id) ON DELETE CASCADE,
  broker_id TEXT NOT NULL,
  broker_ref TEXT NOT NULL,
  PRIMARY KEY (instrument_id, broker_id)
);
CREATE INDEX instrument_broker_refs_broker_idx ON instrument_broker_refs (broker_id, broker_ref);

CREATE TABLE strategy_configs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  broker_account_id UUID NOT NULL REFERENCES broker_accounts (id) ON DELETE RESTRICT,
  instrument_id UUID NOT NULL REFERENCES instruments (id) ON DELETE RESTRICT,
  strategy_id TEXT NOT NULL,
  interval TEXT NOT NULL CHECK (interval IN ('1m', '5m', '15m', '30m', '1h', '1d')),
  params JSONB NOT NULL DEFAULT '{}'::jsonb,
  -- { kind: 'daily', timeIst: 'HH:MM' } | { kind: 'intraday', everyMinutes: n }
  schedule JSONB NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT true,
  -- Signals only. Order placement (Phase 5+) additionally needs the owner's
  -- execution_enabled flag; dry_run stays true for everyone until then.
  dry_run BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, name)
);
CREATE INDEX strategy_configs_user_idx ON strategy_configs (user_id);
CREATE INDEX strategy_configs_enabled_idx ON strategy_configs (enabled) WHERE enabled;

-- Every scheduler run, including skips (spec §9).
CREATE TABLE runs (
  id BIGSERIAL PRIMARY KEY,
  config_id UUID NOT NULL REFERENCES strategy_configs (id) ON DELETE CASCADE,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  status TEXT NOT NULL CHECK (status IN ('RUNNING', 'OK', 'SKIPPED_MARKET_CLOSED', 'SKIPPED_NO_TOKEN', 'SKIPPED_OVERLAP', 'ERROR')),
  trigger TEXT NOT NULL DEFAULT 'schedule' CHECK (trigger IN ('schedule', 'manual')),
  candles_fetched INTEGER,
  signal_type TEXT,
  error_code TEXT,
  error_message TEXT
);
CREATE INDEX runs_config_started_idx ON runs (config_id, started_at DESC);

CREATE TABLE signals (
  id BIGSERIAL PRIMARY KEY,
  run_id BIGINT REFERENCES runs (id) ON DELETE SET NULL,
  config_id UUID NOT NULL REFERENCES strategy_configs (id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('BUY', 'SELL')),
  divergence_type TEXT NOT NULL,
  -- Stable identity of the divergence; one alert per divergence per config.
  signal_key TEXT NOT NULL,
  price NUMERIC(18, 6) NOT NULL,
  rsi NUMERIC(10, 4) NOT NULL,
  pivots JSONB,
  bars_lagged INTEGER NOT NULL,
  candle_time TIMESTAMPTZ NOT NULL,
  generated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  acknowledged_at TIMESTAMPTZ,
  UNIQUE (config_id, signal_key)
);
CREATE INDEX signals_user_generated_idx ON signals (user_id, generated_at DESC);
CREATE INDEX signals_unacked_idx ON signals (user_id) WHERE acknowledged_at IS NULL;

CREATE TABLE market_holidays (
  exchange TEXT NOT NULL,
  day DATE NOT NULL,
  description TEXT NOT NULL,
  PRIMARY KEY (exchange, day)
);
