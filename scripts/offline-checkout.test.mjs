// Offline checkout harness — no network, no real orders.
// Reads .shipsite/plan/offline-checkout.json (the approved pricing contract).
// Empty or missing plans means rejection tests only: this run expects that
// and asserts the sales-closed behaviour plus the rejection contract.
// A mock provider is injected and every request it receives is captured.
// Never ships mock data to the site and never claims hosted checkout passed.

import { readFileSync } from "node:fs";
import { handleCheckout, handlePlan } from "../backend/pay.mjs";

const PLAN_FILE = new URL("../.shipsite/plan/offline-checkout.json", import.meta.url);

function readContract() {
  try {
    return JSON.parse(readFileSync(PLAN_FILE, "utf8"));
  } catch {
    return null; // missing plan file -> rejection tests only
  }
}

// --- injected mock provider (captures requests; no fetch ever leaves here) ---
const captured = [];
const mockProvider = {
  name: "mock",
  createCheckoutSession(request) {
    captured.push(request);
    throw new Error("mock provider must not be reached while sales are closed");
  },
  createSubscription(request) {
    captured.push(request);
    throw new Error("mock provider must not be reached while sales are closed");
  },
};

let failures = 0;
function assert(condition, label) {
  if (condition) console.log(`ok   ${label}`);
  else {
    failures += 1;
    console.log(`FAIL ${label}`);
  }
}

const env = {
  SHIPSITE_PROJECT_ID: "prj_4f5313d1-014",
  SHIPSITE_SITE_URL: "https://ai-room-redesign.com",
  PAYMENT_PROVIDER: "stripe",
  DB: null,
  _provider: mockProvider,
};

const contract = readContract();
const plans = Array.isArray(contract?.plans) ? contract.plans : [];
const rejects = Array.isArray(contract?.reject) ? contract.reject : [];

console.log(`contract: offlineOnly=${contract?.offlineOnly ?? "n/a"} plans=${plans.length} reject=${rejects.join(",") || "n/a"}`);

// 1. Sales are closed: every checkout request is refused before any provider call.
{
  const res = await handleCheckout(
    new Request("https://ai-room-redesign.com/api/pay/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ plan: "pro_monthly" }),
    }),
    env
  );
  assert(res.status === 403, `checkout refused while sales are closed (403, got ${res.status})`);
  const body = await res.json().catch(() => null);
  assert(body?.error === "sales_closed", `checkout answers sales_closed (got ${body?.error})`);
}

// 2. The plan refresh requires a session and never touches a provider.
{
  const res = await handlePlan(
    new Request("https://ai-room-redesign.com/api/pay/plan", { method: "POST" }),
    env,
    null
  );
  assert(res.status === 401, `plan refresh without session is 401 (got ${res.status})`);
}

// 3. Rejection contract: unknown plan, wrong period, missing price.
//    With no approved plans priced, these must be rejected — never invented.
for (const kind of rejects.length ? rejects : ["unknown_plan", "wrong_interval", "missing_price"]) {
  const probe =
    kind === "unknown_plan"
      ? { plan: "does_not_exist", period: "month" }
      : kind === "wrong_interval"
        ? { plan: "pro_monthly", period: "fortnight" }
        : { plan: "pro_monthly", period: "month", amount_usd: null };
  const res = await handleCheckout(
    new Request("https://ai-room-redesign.com/api/pay/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(probe),
    }),
    env
  );
  assert(res.status === 403, `reject ${kind} -> 403 (got ${res.status})`);
}

// 4. No provider request was ever captured, and no plan was invented.
assert(captured.length === 0, `mock provider received no requests (got ${captured.length})`);
assert(plans.length === 0, "contract carries no priced plans -> rejection tests only (nothing invented)");

if (failures) {
  console.error(`\n${failures} offline checkout assertion(s) failed`);
  process.exit(1);
}
console.log("\nall offline checkout assertions passed (no network, no orders)");
