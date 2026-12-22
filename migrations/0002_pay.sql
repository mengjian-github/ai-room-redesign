-- Payment relay and fulfillment tables.
CREATE TABLE IF NOT EXISTS shipsite_relay_receipts (
  receipt_id TEXT PRIMARY KEY,
  project TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS shipsite_pay_receipts (
  receipt_id TEXT PRIMARY KEY,
  order_id TEXT,
  kind TEXT NOT NULL,
  project TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- Durable orders (idempotent fulfillment across direct and relay paths).
CREATE TABLE IF NOT EXISTS shipsite_pay_orders (
  id TEXT PRIMARY KEY,
  project TEXT NOT NULL,
  tier TEXT NOT NULL,
  currency TEXT NOT NULL,
  amount_minor INTEGER NOT NULL,
  period TEXT NOT NULL,
  customer TEXT,
  purchaser TEXT,
  session_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_shipsite_pay_orders_session ON shipsite_pay_orders(session_id);
CREATE INDEX IF NOT EXISTS idx_shipsite_pay_orders_customer ON shipsite_pay_orders(customer);

-- Entitlement rows keyed by subject (user id or guest session), tier, period.
CREATE TABLE IF NOT EXISTS shipsite_entitlements (
  subject TEXT NOT NULL,
  tier TEXT NOT NULL,
  period TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  order_id TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  PRIMARY KEY (subject, tier, period, order_id)
);

CREATE INDEX IF NOT EXISTS idx_shipsite_entitlements_subject ON shipsite_entitlements(subject);

-- Provider order / event dedupe (replay protection).
CREATE TABLE IF NOT EXISTS shipsite_pay_events (
  event_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  project TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
