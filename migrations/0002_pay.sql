-- Payment orders and fulfillment (controlled payments,沿原收款项修复).
-- Additive: every column is new; no existing column, table or row is altered,
-- so the existing users/sessions/orders rows survive untouched.

ALTER TABLE orders ADD COLUMN provider_order_id TEXT;
ALTER TABLE orders ADD COLUMN fulfillment_state TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE orders ADD COLUMN entitlement_until TEXT;
ALTER TABLE orders ADD COLUMN refunded_at TEXT;
ALTER TABLE orders ADD COLUMN project_id TEXT;
ALTER TABLE orders ADD COLUMN currency TEXT;
ALTER TABLE orders ADD COLUMN subscription_id TEXT;
ALTER TABLE orders ADD COLUMN price_id TEXT;
ALTER TABLE orders ADD COLUMN user_id TEXT;
ALTER TABLE orders ADD COLUMN mode TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_provider_order
  ON orders (provider, provider_order_id) WHERE provider_order_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS fulfillment_events (
  provider TEXT NOT NULL,
  order_key TEXT NOT NULL,
  event_kind TEXT NOT NULL,
  event_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'applied',
  detail TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (provider, event_kind, event_id)
);

CREATE TABLE IF NOT EXISTS entitlement_grants (
  provider TEXT NOT NULL,
  order_key TEXT NOT NULL,
  subject TEXT NOT NULL,
  entitlement_until TEXT NOT NULL,
  granted_at INTEGER NOT NULL,
  PRIMARY KEY (provider, order_key, subject)
);
