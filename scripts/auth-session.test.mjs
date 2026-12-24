#!/usr/bin/env node
// Offline harness for the session routes: a standard shipsite_sessions row
// (id, token_hash = SHA-256 hex of the shipsite_session cookie token,
// user_sub, user_email, expires_at ISO) read through the site's own
// GET /api/auth/me and POST /api/auth/logout. In-memory D1 stand-in, no
// network, no credential.
//
// Run: node scripts/auth-session.test.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { handleApi } from "../backend/api.mjs";

const HOST = "ai-room-redesign.com";
const PROJECT = "prj_4f5313d1-014";
const TOKEN = `session-token-${Date.now()}`;
const HASH = createHash("sha256").update(TOKEN, "utf8").digest("hex");

function makeDb(rows) {
  const state = { sessions: [...rows], entitlements: [] };
  return {
    state,
    prepare(sql) {
      const q = sql.replace(/\s+/g, " ").toLowerCase();
      const first = (args) => {
        if (q.includes("shipsite_sessions")) {
          return (
            state.sessions.find((r) => r.token_hash === String(args[0]) && String(r.expires_at) > String(args[1])) ||
            null
          );
        }
        if (q.includes("user_entitlements")) {
          return state.entitlements.find((e) => e.user_id === String(args[1]) && e.status === "active") || null;
        }
        return null;
      };
      const run = (args) => {
        if (q.includes("delete from shipsite_sessions")) {
          const hash = String(args[0]);
          state.sessions = state.sessions.filter((r) => r.token_hash !== hash);
        }
      };
      const stmt = {
        run: async () => run([]),
        first: async () => null,
        all: async () => ({ results: [] }),
        bind: (...args) => ({
          run: async () => run(args),
          first: async () => first(args),
          all: async () => ({ results: [] }),
        }),
      };
      return stmt;
    },
  };
}

const liveRow = (overrides = {}) => ({
  id: "ses_1",
  token_hash: HASH,
  user_sub: "google-oauth2|118000000000000000000",
  user_email: "ada@example.com",
  expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  ...overrides,
});

const hint = Buffer.from(JSON.stringify({ name: "Ada Lovelace", picture: "https://example.com/ada.png" })).toString(
  "base64url"
);

const me = (env, headers = {}) =>
  handleApi(new Request(`https://${HOST}/api/auth/me`, { method: "GET", headers }), env);

const checks = [];
async function check(name, fn) {
  try {
    await fn();
    checks.push({ name, ok: true });
  } catch (err) {
    checks.push({ name, ok: false, detail: err?.message });
  }
}

await check("no cookie answers 401 signedIn:false", async () => {
  const env = { DB: makeDb([liveRow()]), SHIPSITE_PROJECT_ID: PROJECT };
  const res = await me(env);
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { signedIn: false });
});

await check("a standard session row answers signed in with the buyer", async () => {
  const env = { DB: makeDb([liveRow()]), SHIPSITE_PROJECT_ID: PROJECT };
  const res = await me(env, { cookie: `shipsite_session=${TOKEN}; shipsite_session_hint=${hint}` });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.signedIn, true);
  assert.equal(body.user.email, "ada@example.com");
  assert.equal(body.user.name, "Ada Lovelace");
  assert.equal(body.user.picture, "https://example.com/ada.png");
  assert.equal(body.plan, "free");
  assert.equal(body.subscription, false);
});

await check("an expired session row answers 401", async () => {
  const env = {
    DB: makeDb([liveRow({ expires_at: new Date(Date.now() - 60 * 1000).toISOString() })]),
    SHIPSITE_PROJECT_ID: PROJECT,
  };
  const res = await me(env, { cookie: `shipsite_session=${TOKEN}` });
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { signedIn: false });
});

await check("another site's session row is not this site's session", async () => {
  const env = { DB: makeDb([liveRow({ user_email: "someone@other.example" })]), SHIPSITE_PROJECT_ID: PROJECT };
  const res = await me(env, { cookie: "shipsite_session=not-this-row" });
  assert.equal(res.status, 401);
});

await check("logout answers 303 to / and clears both cookies", async () => {
  const db = makeDb([liveRow()]);
  const env = { DB: db, SHIPSITE_PROJECT_ID: PROJECT };
  const res = await handleApi(
    new Request(`https://${HOST}/api/auth/logout`, {
      method: "POST",
      headers: { cookie: `shipsite_session=${TOKEN}; shipsite_session_hint=${hint}` },
    }),
    env
  );
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), "/");
  const setCookie = res.headers.get("set-cookie") || "";
  assert.match(setCookie, /shipsite_session=/);
  assert.match(setCookie, /shipsite_session_hint=/);
  assert.equal(db.state.sessions.length, 0);
});

await check("logout from fetch answers JSON and revokes the row", async () => {
  const db = makeDb([liveRow()]);
  const env = { DB: db, SHIPSITE_PROJECT_ID: PROJECT };
  const res = await handleApi(
    new Request(`https://${HOST}/api/auth/logout`, {
      method: "POST",
      headers: { cookie: `shipsite_session=${TOKEN}`, accept: "application/json", "x-requested-with": "XMLHttpRequest" },
    }),
    env
  );
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") || "", /application\/json/);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(db.state.sessions.length, 0);
});

let failed = 0;
for (const c of checks) {
  console.log(`${c.ok ? "OK  " : "FAIL"} ${c.name}${c.ok ? "" : ` — ${c.detail}`}`);
  if (!c.ok) failed += 1;
}
console.log(`\n${checks.length - failed}/${checks.length} checks passed`);
process.exit(failed === 0 ? 0 : 1);
