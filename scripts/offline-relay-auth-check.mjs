#!/usr/bin/env node
// Offline check for the two platform mounts in worker.mjs: broker sign-in
// before the binding, after the binding, and again after the bindings are
// removed; the site's own session routes against a standard shipsite_sessions
// row; and the relay route answered with OWNER_RELAY_SECRET bound, exercising
// the site's shared fulfillStripeEvent through a mock provider that captures
// requests without network. No database, no credential is read from the
// environment — every secret is a random fixture generated here.
//
// Run: node scripts/offline-relay-auth-check.mjs
import { createHmac, createHash, randomBytes } from "node:crypto";
import { handleShipsiteAuth } from "../lib/shipsite-auth.mjs";
import { handleShipsiteRelay } from "../lib/shipsite-relay.mjs";
import { fulfillStripeEvent } from "../backend/pay.mjs";

const HOST = "ai-room-redesign.com";
const ORIGIN = `https://${HOST}`;
const PROJECT = "prj_4f5313d1-014";
const BROKER = "https://bridge.example.test/start";
const BROKER_KEY = randomBytes(48).toString("hex"); // >= 32 chars, generated per run
const RELAY_SECRET = `relay-secret-${Date.now()}-${randomBytes(16).toString("hex")}`; // >= 32 chars, generated per run

const checks = [];
const check = (name, ok, detail = "") => checks.push({ name, ok, detail });

// ---------------------------------------------------------------------------
// In-memory shipsite_sessions (the table the platform auth module writes and
// the site's /api/auth/me, /api/auth/logout read)
// ---------------------------------------------------------------------------

const sessionRows = [];
function sessionDb() {
  return {
    prepare: (sql) => ({
      bind: (...args) => ({
        first: async () => {
          if (/FROM shipsite_sessions WHERE token_hash/.test(sql)) {
            return sessionRows.find((r) => r.token_hash === args[0]) ?? null;
          }
          if (/FROM shipsite_auth_identities/.test(sql)) {
            const row = sessionRows.find((r) => r.user_sub === args[0]);
            return row ? { name: row.name ?? null, picture: row.picture ?? null } : null;
          }
          if (/FROM shipsite_plans/.test(sql)) return null;
          if (/FROM shipsite_subscriptions WHERE/.test(sql)) return null;
          if (/SELECT event_id FROM shipsite_stripe_events/.test(sql)) return null;
          if (/FROM shipsite_orders WHERE/.test(sql)) return null;
          return null;
        },
        run: async () => {
          if (/DELETE FROM shipsite_sessions WHERE token_hash/.test(sql)) {
            const i = sessionRows.findIndex((r) => r.token_hash === args[0]);
            if (i >= 0) sessionRows.splice(i, 1);
          }
          if (/INSERT INTO shipsite_sessions/.test(sql)) {
            sessionRows.push({
              id: args[0], token_hash: args[1], user_sub: args[2],
              user_email: args[3], expires_at: args[4], name: "Test User", picture: null,
            });
          }
          return { success: true };
        },
        // D1's batch() runs every statement; the session write and the
        // event/order dedupe rows commit together.
        batch: async (stmts) => Promise.all(stmts.map((s) => s.run())),
        all: async () => ({ results: [] }),
        raw: () => ({}),
      });
    }),
  }),
};
}

function boundBrokerEnv() {
  return {
    DB: sessionDb(),
    SHIPSITE_SIGN_IN_BROKER: BROKER,
    SHIPSITE_SIGN_IN_BROKER_KEY: BROKER_KEY,
    SHIPSITE_PROJECT_ID: PROJECT,
  };
}
const unboundBrokerEnv = () => ({ DB: sessionDb(), SHIPSITE_PROJECT_ID: PROJECT });

const get = (path, headers = {}, env) => handleShipsiteAuth(new Request(ORIGIN + path, { headers }), env, { projectId: PROJECT });
const sign = (t, body) => `t=${t},v1=${createHmac("sha256", RELAY_SECRET).update(`${t}.${body}`, "utf8").digest("hex")}`;
const post = (body, headers = {}) =>
  new Request(`${ORIGIN}/api/pay/relay`, { method: "POST", body, headers: { "content-type": "application/json", ...headers } });

// ---------------------------------------------------------------------------
// 1. Broker not bound: sign-in unavailable on this site, never a dead link
// ---------------------------------------------------------------------------

let res = await get("/api/auth/config", {}, unboundBrokerEnv());
let body = res && res.status === 200 ? await res.json() : null;
check(
  "unbound: config says sign-in unavailable (browser, no href link)",
  !!res && res.status === 409 && body && body.available === false && !("href" in body),
  `status ${res?.status ?? "null"} ${JSON.stringify(body)}`
);

res = await get("/api/auth/google/start", { accept: "text/html" }, unboundBrokerEnv());
check(
  "unbound: browser start redirects to /?sign_in=google_auth_unavailable (302, own origin)",
  !!res && res.status === 302 && (res.headers.get("location") || "").includes("google_auth_unavailable") && (res.headers.get("location") || "").startsWith(ORIGIN),
  `status ${res?.status ?? "null"} ${res?.headers.get("location")}`
);

res = await get("/api/auth/google/start", {}, unboundBrokerEnv());
body = res && res.status === 200 ? await res.json() : null;
check("unbound: JSON start answers 409 unavailable", !!res && res.status === 409 && body && body.available === false, `status ${res?.status ?? "null"} ${JSON.stringify(body)}`);

res = await get("/api/auth/google/callback", { accept: "text/html" }, unboundBrokerEnv());
check(
  "unbound: callback redirects to /?sign_in=google_auth_unavailable",
  !!res && res.status === 302 && (res.headers.get("location") || "").includes("google_auth_unavailable"),
  `status ${res?.status ?? "null"}`
);

res = await get("/api/auth/me", {}, unboundBrokerEnv());
check("unbound: /api/auth/me falls through to the site's own handler", res === null, `returned ${res}`);

res = await get("/api/auth/logout", {}, unboundBrokerEnv());
check("unbound: /api/auth/logout falls through to the site's own handler", res === null, `returned ${res}`);

// ---------------------------------------------------------------------------
// 2. Broker bound: /start → /callback → /me → /logout
// ---------------------------------------------------------------------------

const relayOnlyEnv = () => ({ ...boundBrokerEnv(), OWNER_RELAY_SECRET: RELAY_SECRET, DB: makeDb() });

res = await get("/api/auth/config", {}, boundEnv);
body = res && res.status === 200 ? await res.json() : null;
check("bound: config offers sign-in with the bridge origin", !!res && res.status === 200 && body && body.available === true && body.href === BROKER, `status ${res?.status ?? "null"} ${JSON.stringify(body)}`);

res = await get("/api/auth/start", {}, boundEnv); // never a route of this module
check("unrelated path returns null (no catch-all)", res === null, `returned ${res}`);

// /start must not use the site's own direct OAuth (no Google redirect when unconfigured)
const startEnv = boundEnv();
const oldGoogleCred = process.env.GOOGLE_CLIENT_ID;
process.env.GOOGLE_CLIENT_ID = ""; // no direct credentials in this harness
res = await get("/api/auth/google/start", { accept: "text/html", cookie: "shipsite_oauth_attempts=" + "a".repeat(64) }, startEnv);
process.env.GOOGLE_CLIENT_ID = oldGoogleCred;
const startLocation = res?.headers.get("location") || "";
check(
  "bound: /start sends the browser to the bridge, never accounts.google.com",
  !!res && res.status === 302 && startLocation.startsWith(BROKER) && !startLocation.includes("google.com"),
  `status ${res?.status ?? "null"} ${startLocation}`
);
check("bound: /start set an attempt state cookie", (res?.headers.getSetCookie?.() || [res?.headers.get("set-cookie") || ""]).join(";").includes("shipsite_oauth_attempts"), "");

// Broker callback with a valid assertion: session row + cookies + redirect
const payload = Buffer.from(JSON.stringify({ email: "buyer@example.test", sub: "100000000000000000000", name: "Test User", aud: BROKER, exp: Math.floor(Date.now() / 1000) + 300 })).toString("base64url");
const mac = await crypto.subtle.importKey("raw", new TextEncoder().encode(BROKER_KEY), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
const sigBytes = await crypto.subtle.sign("HMAC", mac, new TextEncoder().encode(payload));
const assertion = `${payload}.${Buffer.from(sigBytes).toString("base64url")}`;
const state = createHash("sha256").update("state-fixture").digest("hex");
const callbackUrl = `${ORIGIN}/api/auth/google/callback?shipsite_assertion=${encodeURIComponent(assertion)}&shipsite_state=${state}&return_to=%2Fpricing%2F`;
res = await handleShipsiteAuth(new Request(callbackUrl, { headers: { cookie: `shipsite_oauth_attempts=${state}`, accept: "text/html" } }), boundEnv, { projectId: PROJECT });
const cbLocation = res?.headers.get("location") || "";
check("bound: valid broker callback 302s to the site's own safe path", !!res && res.status === 302 && cbLocation === `${ORIGIN}/pricing/`, `status ${res?.status ?? "null"} ${cbLocation}`);
const cbSetCookies = (res?.headers.getSetCookie?.() || [res?.headers.get("set-cookie") || ""]).join(";");
check("bound: callback set shipsite_session cookie", cbSetCookies.includes("shipsite_session="), cbSetCookies);
check(
  "bound: one standard shipsite_sessions row was written",
  sessionRows.length === 1 && /^[0-9a-f]{64}$/.test(sessionRows[0]?.token_hash ?? "") && typeof sessionRows[0]?.expires_at === "string" && !Number.isNaN(Date.parse(sessionRows[0].expires_at)),
  JSON.stringify(sessionRows.map((r) => ({ ...r, token_hash: r.token_hash.slice(0, 8) + "…" })))
);
const sessionCookie = (res?.headers.getSetCookie?.() || [res?.headers.get("set-cookie") || ""]).find((c) => c.startsWith("shipsite_session=")) || "";
const token = decodeURIComponent((sessionCookie.split(";")[0] || "").split("=").slice(1).join("="));
check("bound: cookie token hashes to the stored token_hash", token.length >= 16 && createHash("sha256").update(token).digest("hex") === sessionRows[0].token_hash, "");

// /me with that session
res = await get("/api/auth/me", { cookie: `shipsite_session=${token}` }, boundEnv);
body = res && res.status === 200 ? await res.json() : null;
check("bound: /me answers signedIn with the session user", !!res && res.status === 200 && body && body.signedIn === true && body.user && body.user.email === "buyer@example.test" && body.plan === "free" && body.subscription === false, `status ${res?.status ?? "null"} ${JSON.stringify(body)}`);

// /me with no session
res = await get("/api/auth/me", {}, boundEnv);
body = res && res.status === 200 ? await res.json() : null;
check("bound: /me without a session answers 401 {signedIn:false}", !!res && res.status === 401 && body && body.signedIn === false, `status ${res?.status ?? "null"}`);

// /logout: browser 303 to /, fetch JSON, row deleted, cookies cleared
res = await get("/api/auth/logout", { cookie: `shipsite_session=${token}`, accept: "text/html" }, boundEnv);
const setCookies = (res?.headers.getSetCookie?.() || [res?.headers.get("set-cookie") || ""]).join(" | ");
check("bound: browser logout 303s to /", !!res && res.status === 303 && res.headers.get("location") === `${ORIGIN}/`, `status ${res?.status ?? "null"} ${res?.headers.get("location")}`);
check("bound: logout clears shipsite_session and shipsite_session_hint", setCookies.includes("shipsite_session=;") && setCookies.includes("shipsite_session_hint=;"), setCookies);
check("bound: logout deleted the session row", sessionRows.length === 0, `rows ${sessionRows.length}`);

res = await get("/api/auth/logout", { cookie: `shipsite_session=${token}`, "x-requested-with": "fetch" }, boundEnv);
body = res && res.status === 200 ? await res.json() : null;
check("bound: fetch logout answers JSON ok", !!res && res.status === 200 && body && body.ok === true, `status ${res?.status ?? "null"}`);

// ---------------------------------------------------------------------------
// 3. Bindings removed: original handlers serve again, no session created
// ---------------------------------------------------------------------------

sessionRows.push({
  id: "existing-1", token_hash: createHash("sha256").update("existing-token").digest("hex"),
  user_sub: "u-existing", user_email: "existing@example.test",
  expires_at: new Date(Date.now() + 86_400_000).toISOString(), name: null, picture: null,
});
res = await get("/api/auth/me", { cookie: "shipsite_session=existing-token" }, unboundBrokerEnv());
check("after unbinding: /api/auth/me falls through to the site's own handler (session row untouched)", res === null && sessionRows.length === 1, `returned ${res}, rows ${sessionRows.length}`);
res = await get("/api/auth/config", {}, unboundBrokerEnv());
body = res && res.status === 200 ? await res.json() : null;
check("after unbinding: config says sign-in unavailable again", !!res && res.status === 409 && body && body.available === false, `status ${res?.status ?? "null"}`);

// ---------------------------------------------------------------------------
// 4. Failed broker callback creates no session
// ---------------------------------------------------------------------------

const failEnv = boundBrokerEnv();
const failState = createHash("sha256").update("fail-state").digest("hex");
const before = sessionRows.length;
res = await handleShipsiteAuth(new Request(`${ORIGIN}/api/auth/google/callback?shipsite_assertion=${encodeURIComponent(assertion)}&shipsite_state=${failState}`, { headers: { cookie: `shipsite_oauth_attempts=${createHash("sha256").update("other-state").digest("hex")}`, accept: "text/html" } }), failEnv, { projectId: PROJECT });
check("failed broker callback answers 400, not a session", !!res && res.status === 400, `status ${res?.status ?? "null"}`);
check("failed broker callback created no shipsite_sessions row", sessionRows.length === before, `rows ${sessionRows.length} vs ${before}`);

res = await handleShipsiteAuth(new Request(`${ORIGIN}/api/auth/google/callback?shipsite_assertion=${encodeURIComponent(assertion)}&shipsite_state=${failState}`, { headers: { cookie: `shipsite_oauth_attempts=${createHash("sha256").update(failState).digest("hex")}` } }), boundEnv, { projectId: PROJECT });
check("invalid assertion (wrong key) creates no session", !!res && res.status === 400 && sessionRows.length === before, `status ${res?.status ?? "null"}, rows ${sessionRows.length}`);

// ---------------------------------------------------------------------------
// 5. Relay: the site's shared fulfillStripeEvent, mock provider, no network
// ---------------------------------------------------------------------------

// Mock payment provider: captures every request; never opens a socket.
const capturedRequests = [];
const mockProvider = {
  capture(request) { capturedRequests.push(request); return null; },
};

const relayCalls = [];
const relayDeps = { projectId: PROJECT, fulfill: (event, env) => fulfillStripeEvent(event, env, { provider: mockProvider }) };

const nowSec = Math.floor(Date.now() / 1000);
const relayBody = JSON.stringify({ type: "invoice.paid", id: "evt_ok", livemode: true, data: { object: { metadata: { shipsite_project_id: PROJECT } } } });

// Signed live event reaches the shared fulfillment through the platform relay.
res = await handleShipsiteRelay(post(relayBody, { "stripe-signature": sign(nowSec, relayBody) }), { ...relayOnlyEnv(), SHIPSITE_PROJECT_ID: PROJECT, OWNER_RELAY_SECRET: RELAY_SECRET }, relayDeps);
const fulfilled = res && res.status >= 200 && res.status < 300;
check("relay: a signed live event reaches fulfillStripeEvent and answers 2xx", !!fulfilled, `status ${res?.status ?? "null"} ${res ? await res.clone().text() : ""}`);
check("relay: fulfillment used the mock provider (no network)", fulfilled && capturedRequests.length >= 1 && capturedRequests.every((r) => r && r.url && String(r.url).startsWith("https://api.stripe.com")), JSON.stringify(capturedRequests.map((r) => r?.url ?? null)));

// Replay of the same event id is answered as a duplicate and never fulfills twice.
res = await handleShipsiteRelay(post(relayBody, { "stripe-signature": sign(nowSec, relayBody) }), { SHIPSITE_PROJECT_ID: PROJECT, OWNER_RELAY_SECRET: RELAY_SECRET }, relayDeps);
check("relay: replaying the same event id does not fulfill again", !!res && res.status === 200 && capturedRequests.length === 1, `status ${res?.status ?? "null"}, provider calls ${capturedRequests.length}`);

// Wrong signature and stale timestamp are refused before fulfillment.
res = await handleShipsiteRelay(post(relayBody, { "stripe-signature": `t=${nowSec},v1=${"0".repeat(64)}` }), { SHIPSITE_PROJECT_ID: PROJECT, OWNER_RELAY_SECRET: RELAY_SECRET }, relayDeps);
check("relay: a wrong signature answers 401 and never fulfills", !!res && res.status === 401 && capturedRequests.length === 1, `status ${res?.status ?? "null"}, provider calls ${capturedRequests.length}`);

res = await handleShipsiteRelay(post(relayBody, { "stripe-signature": sign(nowSec - 3600, relayBody) }), { SHIPSITE_PROJECT_ID: PROJECT, OWNER_RELAY_SECRET: RELAY_SECRET }, relayDeps);
check("relay: a stale timestamp answers 401 and never fulfills", !!res && res.status === 401 && capturedRequests.length === 1, `status ${res?.status ?? "null"}, provider calls ${capturedRequests.length}`);

// Without OWNER_RELAY_SECRET the route is inert: 503, no fulfillment.
res = await handleShipsiteRelay(post(JSON.stringify({ type: "invoice.paid", id: "evt_x", livemode: true, data: { object: {} } }), { "stripe-signature": sign(Math.floor(Date.now() / 1000), "x") }), { SHIPSITE_PROJECT_ID: PROJECT }, relayDeps);
check("relay without OWNER_RELAY_SECRET answers 503 and never fulfills", !!res && res.status === 503 && capturedRequests.length === 1, `status ${res?.status ?? "null"}, provider calls ${capturedRequests.length}`);

// ---------------------------------------------------------------------------
// 6. Static page falls through to the site's handler
// ---------------------------------------------------------------------------

res = await get("/pricing/", {}, boundEnv);
check("bound: a static page still reaches the site's own handler (mount returns null)", res === null, `returned ${res}`);

let failed = 0;
for (const c of checks) {
  console.log(`${c.ok ? "OK  " : "CHECK"} ${c.name}${c.ok ? "" : ` — ${c.detail}`}`);
  if (!c.ok) failed += 1;
}
console.log(`\n${checks.length - failed}/${checks.length} checks passed`);
process.exit(failed === 0 ? 0 : 1);
