#!/usr/bin/env node
// Offline harness: the real POST /api/pay/relay handler and the checkout
// mapping, run against a temporary signing key and a captured (never sent)
// provider. No network, no real order, no credential is read or written.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { handleRelay } from "../backend/pay-relay.mjs";

process.env.PAY_PROVIDER_CAPTURE_ONLY = "1";

const SECRET = "relay-test-secret-" + Date.now(); // temporary signing key, local only
const PROJECT = "prj_4f5313d1-014";
const HOST = "ai-room-redesign.com";
const RAW = '{"type":"shipsite.relay.probe","project":"prj_4f5313d1-014","host":"ai-room-redesign.com"}';
const SIGNED_OVER = "t=1700000000.v1=";

function sign(secret, timestamp, body) {
  const mac = createHmac("sha256", secret).update(`${timestamp}.${body}`, "utf8").digest("hex");
  return `t=${timestamp},v1=${mac}`;
}

let orderRows = [];
let entRows = [];
const orderTable = () => ({
  bind: (...b) => ({
    first: async () => orderRows.find((r) => r.order_id === b[0]) || null,
    run: async () => undefined,
    all: async () => ({ results: orderRows }),
  }),
});
const entTable = () => ({
  bind: (...b) => ({
    first: async () => entRows.find((r) => r.provider_order_id === b[0]) || null,
    run: async () => undefined,
    all: async () => ({ results: entRows }),
  }),
});

function makeEnv(overrides = {}) {
  return {
    SHIPSITE_PROJECT_ID: PROJECT,
    PUBLIC_SALES_ENABLED: "0",
    OWNER_RELAY_SECRET: SECRET,
    PAYMENT_TEST_SECRET_KEY: "sk_test_local",
    DB: {
      prepare(sql) {
        if (sql.includes("FROM orders")) return orderTable();
        if (sql.includes("FROM user_entitlements")) return entTable();
        return { bind: () => ({ first: async () => null, run: async () => undefined, all: async () => ({ results: [] }) }) };
      },
    },
    ...overrides,
  };
}

const request = (body, sig, extra = {}) =>
  new Request("https://ai-room-redesign.com/api/pay/relay", {
    method: "POST",
    headers: { "content-type": "application/json", ...(sig ? { "stripe-signature": sig } : {}), ...extra },
    body,
  });

const now = 1700000000;
const freshSig = () => sign(SECRET, now, RAW);

// 1. A fresh, correctly signed probe answers 204 with the host header and
//    changes no order or entitlement row.
{
  const res = await handleRelay(request(RAW, freshSig()), makeEnv());
  assert.equal(res.status, 204, "probe must answer 204");
  assert.equal(res.headers.get("X-Shipsite-Relay-Host"), HOST, "header must name the host");
  assert.equal(orderRows.length, 0, "probe must not write orders");
  assert.equal(entRows.length, 0, "probe must not write entitlements");
  console.log("ok  probe -> 204 with X-Shipsite-Relay-Host, no data mutation");
}

// 2. Wrong host signed correctly -> 403. Wrong project -> 403.
for (const [label, body] of [
  ["wrong host", `{"type":"shipsite.relay.probe","project":"${PROJECT}","host":"evil.example"}`],
  ["wrong project", `{"type":"shipsite.relay.probe","project":"prj_00000000-0000-0000-0000-000000000000","host":"${HOST}"}`],
]) {
  const sig = sign(SECRET, now, body);
  const res = await handleRelay(request(body, sig), makeEnv());
  assert.equal(res.status, 403, `${label} must answer 403`);
  console.log(`ok  ${label} -> 403`);
}

// 3. Wrong signature -> 400/401/403; missing signature or missing secret -> fail closed.
{
  const bad = sign(SECRET + "x", now, RAW);
  let res = await handleRelay(request(RAW, bad), makeEnv());
  assert.ok([400, 401, 403].includes(res.status), "bad signature must be rejected");
  res = await handleRelay(request(RAW, null), makeEnv());
  assert.ok([400, 401, 403].includes(res.status), "missing signature must be rejected");
  res = await handleRelay(request(RAW, freshSig()), makeEnv({ OWNER_RELAY_SECRET: "" }));
  assert.equal(res.status, 503, "fail closed without OWNER_RELAY_SECRET");
  res = await handleRelay(request(RAW, freshSig()), makeEnv({ OWNER_RELAY_SECRET: undefined }));
  assert.equal(res.status, 503, "fail closed without OWNER_RELAY_SECRET (absent)");
  console.log("ok  bad/absent signature rejected; no secret -> 503 fail-closed");
}

// 4. A stale timestamp is rejected even with a correct signature.
{
  const stale = sign(SECRET, now - 600, RAW);
  const res = await handleRelay(request(RAW, stale), makeEnv());
  assert.ok([400, 401, 403].includes(res.status), "stale timestamp must be rejected");
  console.log("ok  stale timestamp rejected");
}

// 5. A probe must never read or write orders, even when one exists.
{
  orderRows = [{ order_id: "ord_live_1", status: "pending" }];
  const res = await handleRelay(request(RAW, freshSig()), makeEnv());
  assert.equal(res.status, 204);
  assert.equal(orderRows.length, 1, "probe must not create rows");
  assert.equal(orderRows[0].status, "pending", "probe must not mutate the order");
  orderRows = [];
  console.log("ok  probe leaves an existing order untouched");
}

// 6. A real signed event without an id is rejected; with an id it goes through
//    the webhook path (no saved order -> acknowledged, no grant).
{
  const body = JSON.stringify({ id: "evt_missing_order", type: "invoice.paid", livemode: true });
  const res = await handleRelay(request(body, sign(SECRET, now, body)), makeEnv());
  assert.equal(res.status, 400, "real event without a matching order must not grant");
  const body2 = JSON.stringify({ id: "evt_no_order", type: "invoice.paid", livemode: true });
  const res2 = await handleRelay(request(body2, sign(SECRET, now, body2)), makeEnv());
  assert.equal(res2.status, 204, "signed, unrelated notification acknowledged without side effects");
  console.log("ok  real events run through the webhook checks (no order -> no grant)");
}

console.log("\nAll offline relay assertions passed.");
