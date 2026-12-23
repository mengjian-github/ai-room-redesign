-- Room Redesign AI — orders and entitlements for the gated payment surface.
-- Created to match backend/pay.mjs (fulfillOnce, handlePlan, refund paths).
-- Sales stay paused at launch; these tables simply give the webhook and
-- checkout return handlers a durable home from day one.

CREATE TABLE IF NOT EXISTS orders_plans (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  provider_order_id TEXT NOT NULL,
  order_id_digest TEXT,
  project_id TEXT NOT NULL DEFAULT '',
  user_id TEXT,
  guest_session_id TEXT,
  tier_id TEXT NOT NULL,
  period TEXT NOT NULL DEFAULT 'monthly',
  amount_usd REAL,
  currency TEXT NOT NULL DEFAULT 'usd',
  status TEXT NOT NULL DEFAULT 'pending',
  mode TEXT NOT NULL DEFAULT 'test',
  fulfilled_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_plans_provider_order
  ON orders_plans (provider, provider_order_id, mode);
CREATE INDEX IF NOT EXISTS idx_orders_plans_project
  ON orders_plans (project_id, created_at);

CREATE TABLE IF NOT EXISTS user_entitlements (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL DEFAULT '',
  user_id TEXT,
  guest_session_id TEXT,
  plan_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  provider_order_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  current_period_end TEXT,
  quantity INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_user_entitlements_subject
  ON user_entitlements (project_id, user_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_user_entitlements_order_active
  ON user_entitlements (project_id, provider, provider_order_id, status);
