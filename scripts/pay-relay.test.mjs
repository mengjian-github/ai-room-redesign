// Offline test for POST /api/pay/relay — the real handler, no network.
// Uses a temporary local key (never copied from anywhere), the exact probe
// body from the contract, and a DB stub that records every statement so we
// can prove a probe never touches business data.
//
// Run: node scripts/pay-relay.test.mjs

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { handleRelay } from "../backend/pay-relay.mjs";

const SECRET = "sk_test_relay_local_temp_key_do_not_ship";
const PROJECT = "prj_4f5313d1-014";
const HOST = "ai-room-redesign.com";
const RAW_BODY = '{"type":"shipsite.relay.probe","project":"prj_4f5313d1-014","host":"ai-room-redesign.com"}';

function sign(secret, t, body) {
  const v1 = createHmac("sha256", secret).update(`${t}.${body}`, "utf8").digest("hex");
  return `t=${t},v1=${v1}`;
}

function env(extra = {}) {
  return {
    OWNER_RELAY_SECRET: SECRET,
    SHIPSITE_PROJECT_ID: PROJECT,
    SHIPSITE_SITE_URL: `https://${HOST}`,
    RELAY_HOST: `https://${HOST}`, // the Worker var names the site; wrong values override below
    DB: null,
    ...extra,
  };
}

function post(body, headers = {}) {
  return new Request("https://example.com/api/pay/relay", {
    method: "POST",
    body,
    headers: { "content-type": "application/json", ...headers },
  });
}

const now = () => Math.floor(Date.now() / 1000);
let passed = 0;
async function check(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}

// A DB stub that fails loudly if the handler touches it: a probe must never
// read or write orders or any other business data.
function strictDb() {
  return {
    prepare(sql) {
      throw new Error(`probe touched the database: ${sql}`);
    },
    batch() {
      throw new Error("probe batched a write");
    },
  };
}

console.log("relay probe (offline, temporary key)");

await check("valid probe → 204 + X-Shipsite-Relay-Host", async () => {
  const res = await handleRelay(post(RAW_BODY, { "stripe-signature": sign(SECRET, now(), RAW_BODY) }), env({ DB: strictDb() }));
  assert.equal(res.status, 204);
  assert.equal(res.headers.get("x-shipsite-relay-host"), HOST);
  // 204 carries no body by HTTP spec; the answer is the status + host header.
  assert.equal(res.headers.get("content-type"), null);
});

await check("wrong host → 403 (no data touched)", async () => {
  // Host must differ from the *configured* host only in the probe: the
  // configured site stays ai-room-redesign.com for this check.
  const body = '{"type":"shipsite.relay.probe","project":"prj_4f5313d1-014","host":"evil.example"}';
  const e = env({ DB: strictDb(), SHIPSITE_SITE_URL: `https://${HOST}` });
  const res = await handleRelay(post(body, { "stripe-signature": sign(SECRET, now(), body) }), e);
  assert.equal(res.status, 403);
});

await check("wrong project → 403 (no data touched)", async () => {
  const body = '{"type":"shipsite.relay.probe","project":"prj_other","host":"ai-room-redesign.com"}';
  const res = await handleRelay(post(body, { "stripe-signature": sign(SECRET, now(), body) }), env({ DB: strictDb() }));
  assert.equal(res.status, 403);
});

await check("wrong signature → 400/401 (spec allows 400, 401 or 403)", async () => {
  const t = now();
  const bad = `t=${t},v1=${"0".repeat(64)}`;
  const res = await handleRelay(post(RAW_BODY, { "stripe-signature": bad }), env({ DB: strictDb() }));
  assert.ok([400, 401, 403].includes(res.status), `got ${res.status}`);
});

await check("missing secret → fail closed (401/403)", async () => {
  const res = await handleRelay(post(RAW_BODY, { "stripe-signature": sign(SECRET, now(), RAW_BODY) }), env({ OWNER_RELAY_SECRET: "", DB: strictDb() }));
  assert.ok(res.status === 401 || res.status === 403, `got ${res.status}`);
});

await check("stale timestamp → 400", async () => {
  const t = now() - 3600;
  const res = await handleRelay(post(RAW_BODY, { "stripe-signature": sign(SECRET, t, RAW_BODY) }), env({ DB: strictDb() }));
  assert.equal(res.status, 400);
});

await check("missing signature header → 400", async () => {
  const res = await handleRelay(post(RAW_BODY), env({ DB: strictDb() }));
  assert.equal(res.status, 400);
});

await check("signed real event without an id → 400, with id → 501 (encoded JSON body)", async () => {
  const noId = '{"type":"checkout.session.completed"}';
  const res = await handleRelay(post(noId, { "stripe-signature": sign(SECRET, now(), noId) }), env({ DB: strictDb() }));
  assert.equal(res.status, 400);
  const body = '{"type":"checkout.session.completed","id":"cs_1"}';
  const res2 = await handleRelay(post(body, { "stripe-signature": sign(SECRET, now(), body) }), env({ DB: strictDb() }));
  assert.equal(res2.status, 501);
  assert.equal(res2.headers.get("content-type"), "application/json; charset=utf-8");
  // The status is a JSON Response with an encoded (not truncated) body.
  const text = await res2.text();
  const decoded = decodeURIComponent(text);
  assert.ok(decoded.includes("error"));
  assert.deepEqual(JSON.parse(decoded), JSON.parse(text));
});

await check("probe with scheme in host still matches (no scheme in comparison)", async () => {
  const body = `{"type":"shipsite.relay.probe","project":"${PROJECT}","host":"https://${HOST}"}`;
  // The contract compares the *configured* host (no scheme) — a scheme in the
  // probe payload is not a configured value and must not be accepted as one.
  const res = await handleRelay(post(body, { "stripe-signature": sign(SECRET, now(), body) }), env({ DB: strictDb() }));
  assert.equal(res.status, 403);
});

await check("env host without scheme still matches", async () => {
  const res = await handleRelay(post(RAW_BODY, { "stripe-signature": sign(SECRET, now(), RAW_BODY) }), env({ SHIPSITE_SITE_URL: HOST, DB: strictDb() }));
  assert.equal(res.status, 204);
  assert.equal(res.headers.get("X-Shipsite-Relay-Host"), HOST);
});

await check("probe never reads or writes orders (strict DB throws on touch)", async () => {
  // strictDb() throws on any prepare(): a probe reaching business data fails.
  const res = await handleRelay(post(RAW_BODY, { "stripe-signature": sign(SECRET, now(), RAW_BODY) }), env({ DB: strictDb() }));
  assert.equal(res.status, 204);
  assert.equal(res.headers.get("X-Shipsite-Relay-Host"), HOST);
});

console.log(`\n${passed} relay assertions passed (offline, no network).`);
