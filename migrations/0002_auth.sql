-- The restored account flow: Google sign-in sessions live in the site's own D1
-- (users / sessions tables from 0001_init.sql are kept exactly as they are, so
-- existing user ids and sessions are preserved). This migration only adds what
-- the OAuth handshake needs on top.

ALTER TABLE users ADD COLUMN name TEXT;
ALTER TABLE users ADD COLUMN picture TEXT;

CREATE TABLE IF NOT EXISTS oauth_states (
  state TEXT PRIMARY KEY,
  nonce TEXT NOT NULL,
  return_to TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_oauth_states_created ON oauth_states (created_at);
