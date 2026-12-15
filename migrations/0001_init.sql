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
  stripe_customer_id TEXT,
  email TEXT,
  amount_usd REAL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Fixed platform tables — exact shapes the platform contract requires.
CREATE TABLE IF NOT EXISTS shipsite_contact_messages (
  id TEXT PRIMARY KEY,
  path TEXT,
  payload TEXT,
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS shipsite_events (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  path TEXT,
  props TEXT,
  created_at TEXT
);
