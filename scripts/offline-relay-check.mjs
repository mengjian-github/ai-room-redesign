#!/usr/bin/env node
// Offline check for POST /api/pay/relay: the platform's signed relay answers
// the probe and every refusal exactly as the live route does, and a signed
// live event reaches the site's shared fulfillStripeEvent. No network, no
// database, no credential is read from the environment.
//
// Run: node scripts/offline-relay-check.mjs
import { createHmac } from "node:crypto";
import { handleShipsiteRelay } from "../lib/shipsite-relay.mjs";

import { randomBytes } from "node:crypto";

const HOST = "ai-room-redesign.com";
const PROJECT = "prj_4f5313d1-014";
// The relay route is inert until OWNER_RELAY_SECRET is bound: without it the
// module answers 503 relay_not_configured, which is a setup state, not the
// contract this harness asserts on. Generated per run, never a real secret.
const SECRET = `relay-secret-${Date.now()}-${randomBytes(16).toString("hex")}`;
const now = () => Math.floor(Date.now() / 1000);

const sign = (secret, t, body) => `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`, "utf8").digest("hex")}`;

const post = (body, headers = {}) =>
  new Request(`https://${HOST}/api/pay/relay`, {
    method: "POST",
    body,
    headers: { "content-type": "application/json", ...headers },
  });

const env = () => ({ OWNER_RELAY_SECRET: SECRET, SHIPSITE_PROJECT_ID: PROJECT, NEXT_PUBLIC_SITE_URL: `https://${HOST}` });
const deps = (fulfill = async () => ({ received: true })) => ({ projectId: PROJECT, fulfill });

const checks = [];
const check = (name, ok, detail = "") => checks.push({ name, ok, detail });

let res = await handleShipsiteRelay(post(JSON.stringify({ type: "shipsite.relay.probe", project: PROJECT, host: HOST })), env(), deps());
check("probe: project + host answer 204 with the host header", res.status === 204 && res.headers.get("x-shipsite-relay-host") === HOST, `status ${res.status}`);

res = await handleShipsiteRelay(post(JSON.stringify({ type: "shipsite.relay.probe", project: PROJECT, host: "other.example.com" })), env(), deps());
check("probe: another host answers 403", res.status === 403, `status ${res.status}`);

res = await handleShipsiteRelay(post("{}", { "stripe-signature": sign("wrong", now(), "{}") }), env(), deps());
check("wrong signature answers 401", res.status === 401, `status ${res.status}`);

res = await handleShipsiteRelay(post("{}", { "stripe-signature": sign(SECRET, now() - 3600, "{}") }), env(), deps());
check("stale timestamp answers 401", res.status === 401, `status ${res.status}`);

res = await handleShipsiteRelay(post("{}", {}), env(), deps());
check("missing signature answers 401", res.status === 401, `status ${res.status}`);

res = await handleShipsiteRelay(post("{}", { "stripe-signature": sign(SECRET, now(), "{}") }), { ...env(), OWNER_RELAY_SECRET: "" }, deps());
check("missing relay secret answers 503", res.status === 503, `status ${res.status}`);

const body = JSON.stringify({ id: "evt_relay_check_1", type: "invoice.paid", livemode: true, data: { object: {} } });
let seen = [];
res = await handleShipsiteRelay(post(body, { "stripe-signature": sign(SECRET, now(), body) }), env(), deps(async (event) => { seen.push(event.id); return { received: true }; }));
check("signed live event reaches fulfillment and answers 204", res.status === 204 && seen.length === 1 && seen[0] === "evt_relay_check_1", `status ${res.status}, calls ${seen.length}`);

const noId = JSON.stringify({ type: "invoice.paid", livemode: true, data: { object: {} } });
res = await handleShipsiteRelay(post(noId, { "stripe-signature": sign(SECRET, now(), noId) }), env(), deps());
check("real event without an id answers 400", res.status === 400, `status ${res.status}`);

const testMode = JSON.stringify({ id: "evt_relay_check_test", type: "invoice.paid", livemode: false, data: { object: {} } });
res = await handleShipsiteRelay(post(testMode, { "stripe-signature": sign(SECRET, now(), testMode) }), env(), deps());
check("test-mode event answers 400", res.status === 400, `status ${res.status}`);

let failed = 0;
for (const c of checks) {
  console.log(`${c.ok ? "OK  " : "CHECK"} ${c.name}${c.ok ? "" : ` — ${c.detail}`}`);
  if (!c.ok) failed += 1;
}
console.log(`\n${checks.length - failed}/${checks.length} checks passed`);
process.exit(failed === 0 ? 0 : 1);
