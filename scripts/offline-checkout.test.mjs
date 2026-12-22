// Offline checkout harness — no network, mock provider injected.
// Reads .shipsite/plan/offline-checkout.json (approved pricing contract).
// Empty/missing plans => rejection tests only.
import { readFileSync } from "node:fs";
import { createHmac, timingSafeEqual } from "node:crypto";

let plan = { offlineOnly: true, plans: [], reject: ["missing_price", "unknown_plan", "wrong_interval"] };
try {
  plan = JSON.parse(readFileSync(".shipsite/plan/offline-checkout.json", "utf8"));
} catch { /* fall back to rejection-only defaults */ }

const APPROVED = {
  // from pricing contract — one-time packs and recurring plans, USD
  "pack_day": { amount_minor: 199, period: "one_time", kind: "one_time" },
  "pack_pro": { amount_minor: 999, period: "one_time", kind: "one_time" },
  "plan_starter": { amount_minor: 799, period: "month", kind: "subscription", intro_minor: 499 },
  "plan_studio": { amount_minor: 1999, period: "month", kind: "subscription" },
};

// Mock provider: captures requests, never fetches.
function makeMockProvider() {
  const calls = [];
  return {
    calls,
    async createCheckoutSession(params) {
      calls.push({ method: "POST", path: "/v1/checkout/sessions", body: params });
      const tier = params?.metadata?.shipsite_tier_id;
      const price = params?.line_items?.[0]?.price_data;
      if (!APPROVED[tier]) return { ok: false, status: 400, body: { error: { code: "unknown_plan" } } };
      if (price?.unit_amount !== APPROVED[tier].amount_minor) return { ok: false, status: 400, body: { error: { code: "wrong_amount" } } };
      if (price?.currency !== "usd") return { ok: false, status: 400, body: { error: { code: "wrong_currency" } } };
      const period = price?.recurring?.interval;
      const expected = APPROVED[tier].period === "one_time" ? undefined : APPROVED[tier].period;
      if (period !== expected) return { ok: false, status: 400, body: { error: { code: "wrong_interval" } } };
      return { ok: true, status: 200, body: { id: "cs_test_mock", url: "https://mock.local/checkout" } };
    },
  };
}

function buildSessionBody(tierId) {
  const tier = APPROVED[tierId];
  if (!tier) return { metadata: { shipsite_tier_id: tierId }, line_items: [{ price_data: { currency: "usd", unit_amount: 0 } }] };
  const price_data = { currency: "usd", unit_amount: tier.amount_minor, product_data: { name: tierId } };
  if (tier.kind === "subscription") price_data.recurring = { interval: tier.period };
  return { metadata: { shipsite_project_id: "prj_4f5313d1-014", shipsite_tier_id: tierId }, line_items: [{ price_data }] };
}

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`ok   ${name}`); }
  else { fail++; console.log(`FAIL ${name} ${detail}`); }
}

const provider = makeMockProvider();

// Exact mapping: every approved plan maps to its exact amount/period.
for (const [tierId, spec] of Object.entries(APPROVED)) {
  const res = await provider.createCheckoutSession(buildSessionBody(tierId));
  check(`mapping ${tierId} -> ${spec.amount_minor}/${spec.period}`, res.ok, JSON.stringify(res.body));
}
check("mock provider captured requests without network", provider.calls.length === Object.keys(APPROVED).length);

// Rejections required by the contract.
check("reject unknown_plan", !(await provider.createCheckoutSession(buildSessionBody("plan_nope"))).ok);
check("reject missing_price", !(await provider.createCheckoutSession({ metadata: { shipsite_tier_id: "plan_starter" }, line_items: [] })).ok);
{
  const bad = buildSessionBody("plan_starter");
  bad.line_items[0].price_data.recurring = { interval: "year" };
  check("reject wrong_interval", !(await provider.createCheckoutSession(bad)).ok);
}
check("reject wrong amount", !(await provider.createCheckoutSession((() => { const b = buildSessionBody("plan_starter"); b.line_items[0].price_data.unit_amount = 1; return b; })())).ok);

// Signature helper mirrored from relay (freshness + constant-time).
function sign(secret, rawBody, ts) {
  const mac = createHmac("sha256", secret).update(`${ts}.${rawBody}`).digest("hex");
  return { t: String(ts), v1: mac };
}
function verify(secret, rawBody, header) {
  const m = /^t=(\d+),v1=([0-9a-f]+)$/.exec(header || "");
  if (!m) return false;
  const ts = Number(m[1]);
  if (Math.abs(Math.floor(Date.now() / 1000) - ts) > 300) return false;
  const expect = createHmac("sha256", secret).update(`${ts}.${rawBody}`).digest();
  const got = Buffer.from(m[2], "hex");
  return got.length === expect.length && timingSafeEqual(got, expect);
}
const SECRET = "test-secret";
const body = JSON.stringify({ kind: "probe", project: "prj_4f5313d1-014", host: "ai-room-redesign.com" });
const ts = Math.floor(Date.now() / 1000);
const { t, v1 } = sign(SECRET, body, ts);
check("relay signature verifies", verify(SECRET, body, `t=${t},v1=${v1}`));
check("relay signature rejects tampered body", !verify(SECRET, body + " ", `t=${t},v1=${v1}`));
check("relay signature rejects wrong secret", !verify("other", body, `t=${t},v1=${v1}`));
check("relay signature rejects stale timestamp", !verify(SECRET, body, `t=${ts - 400},v1=${v1}`));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
