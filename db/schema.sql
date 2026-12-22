-- Room Redesign AI — initial schema.
-- Free wall recolor runs entirely in the browser; the paid AI restyle is a
-- later, gated feature (free-first launch), but its tables are defined here so
-- the Worker's /api/restyle readiness probe has a home from day one.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  google_sub TEXT UNIQUE NOT NULL,
  email TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS usage_allowances (
  subject TEXT NOT NULL,
  period_key TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (subject, period_key)
);

CREATE TABLE IF NOT EXISTS restyle_jobs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  style TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_restyle_jobs_user ON restyle_jobs (user_id, created_at);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  tier TEXT NOT NULL,
  status TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'stripe',
  stripe_session_id TEXT UNIQUE,
  provider_order_id TEXT,
  customer_id TEXT,
  period TEXT,
  amount_usd REAL,
  currency TEXT,
  project_id TEXT,
  fulfillment_state TEXT NOT NULL DEFAULT 'pending',
  entitlement_until TEXT,
  refunded_at TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_provider_order
  ON orders (provider, provider_order_id) WHERE provider_order_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS fulfillment_events (
  provider TEXT NOT NULL,
  order_id TEXT NOT NULL,
  event_kind TEXT NOT NULL,
  event_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'applied',
  detail TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (provider, event_kind, event_id)
);

CREATE TABLE IF NOT EXISTS entitlement_grants (
  provider TEXT NOT NULL,
  order_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  entitlement_until TEXT NOT NULL,
  granted_at INTEGER NOT NULL,
  PRIMARY KEY (provider, order_id, subject)
);

CREATE TABLE IF NOT EXISTS shipsite_contact_messages (
  id TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shipsite_events (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  path TEXT NOT NULL,
  props TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shipsite_events_created ON shipsite_events (created_at);
