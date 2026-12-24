-- Room Redesign AI — the platform's auth sessions and the Stripe event log
-- shared by the signed webhook and the signed relay. Both tables are read and
-- written by worker.mjs only (handleShipsiteAuth, handleShipsiteRelay).
--
--   shipsite_sessions    one row per session; token_hash is the SHA-256 hex
--                        of the shipsite_session cookie's token, so the raw
--                        token never lands in the database.
--   shipsite_stripe_events  one row per Stripe event id that reached this
--                        site's fulfillment, so a retry or a second delivery
--                        channel (webhook and relay) never grants twice.

CREATE TABLE IF NOT EXISTS shipsite_sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL,
  user_sub TEXT,
  user_email TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_shipsite_sessions_hash
  ON shipsite_sessions (token_hash);
CREATE INDEX IF NOT EXISTS idx_shipsite_sessions_user
  ON shipsite_sessions (user_sub);

CREATE TABLE IF NOT EXISTS shipsite_auth_events (
  id TEXT PRIMARY KEY,
  subject TEXT,
  user_email TEXT,
  action TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shipsite_stripe_events (
  event_id TEXT PRIMARY KEY,
  provider TEXT NOT NULL DEFAULT 'stripe',
  event_type TEXT NOT NULL,
  livemode INTEGER NOT NULL DEFAULT 0,
  project_id TEXT,
  order_id TEXT,
  result TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shipsite_stripe_events_order
  ON shipsite_stripe_events (project_id, order_id, event_type);
