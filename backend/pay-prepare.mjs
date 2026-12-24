// Prepared checkout inputs for /api/pay/checkout: the approved catalog, the
// keys the environment was given and the plan the Worker will charge for.
//
// catalogFor reads the approved plan's offline catalog
// (.shipsite/plan/offline-checkout.json, read by the build) and nothing else.
// Its plans carry the approved tier id, the amount in USD, the period
// ("month" | "year") and a currency. The file ships without provider product
// ids on purpose: they are per store and per environment, and an id the owner
// registers is read from the pricing contract, never invented here.
// An empty or missing catalog means this site cannot price a plan: checkout
// refuses, and the site says so. It never fills a price in.
//
// Every value here is derived, none is hard-coded: the key the checkout
// charges with decides the mode and the price id prefix, and SHIPSITE_PROJECT_ID
// is the Worker var for this site (a literal project id is a defect).

import { readFileSync } from "node:fs";

// Resolved once, defensively. The deployed Worker's module URL is not a usable
// base for this relative path, and a URL that cannot be resolved has to mean
// "no catalog" rather than a module that fails to load: an import-time throw
// here takes every /api route down with it, because this module is imported by
// the payment surface that backend/api.mjs pulls in for every request.
const CATALOG = (() => {
  try {
    return new URL("../.shipsite/plan/offline-checkout.json", import.meta.url);
  } catch {
    return null;
  }
})();

/** The approved tiers, amounts and periods; [] when the plan ships no catalog. */
export function catalogFor(env) {
  if (!CATALOG) return [];
  let file;
  try {
    file = readFileSync(CATALOG, "utf8");
  } catch {
    return [];
  }
  let parsed;
  try {
    parsed = JSON.parse(file);
  } catch {
    return [];
  }
  const plans = Array.isArray(parsed?.plans) ? parsed.plans : [];
  const currency = typeof parsed?.currency === "string" ? parsed.currency : "usd";
  return plans
    .filter((plan) => plan && typeof plan.id === "string" && typeof plan.amount === "number")
    .map((plan) => ({
      id: plan.id,
      amount: plan.amount,
      currency: typeof plan.currency === "string" ? plan.currency : currency,
      period: plan.period === "year" ? "year" : "month",
      priceId: typeof plan.priceId === "string" && plan.priceId ? plan.priceId : null,
      productId: typeof plan.productId === "string" && plan.productId ? plan.productId : null,
    }));
}

/** live or test, read from the key the checkout charges with (sk_live_/rk_live_ is live). */
export function paymentMode(env) {
  const key = String(env?.PAYMENT_SECRET_KEY || env?.PAYMENT_TEST_SECRET_KEY || "");
  return /_(live|test)_/.test(key) ? (/_(live)_/.test(key) ? "live" : "test") : "setup";
}

/** The key checkout charges with: the live key in production, the test key on the preview. */
export function paymentKey(env) {
  return paymentMode(env) === "live"
    ? String(env?.PAYMENT_SECRET_KEY || "")
    : String(env?.PAYMENT_TEST_SECRET_KEY || "");
}

/** keysBound: the key the checkout charges with is there. */
export function keysBound(env) {
  return paymentKey(env).length > 0;
}

/** The project every product and checkout is tagged with: this site's own var, never a literal. */
export function projectId(env) {
  return String(env?.SHIPSITE_PROJECT_ID || "");
}

/** The tier the checkout will charge: the catalog's own entry, or null (no price, no checkout). */
export function planFor(env, planId, period) {
  if (typeof planId !== "string" || !planId) return null;
  const wanted = period === "year" ? "year" : "month";
  const plan = catalogFor(env).find((entry) => entry.id === planId);
  if (!plan) return null;
  // The catalog sells one period per tier; a request for the other is refused
  // rather than silently priced at the other period's amount.
  if (plan.period !== wanted) return null;
  return plan;
}

/** The status the site shows: ready only when a key and a priced catalog are both there. */
export function readiness(env) {
  const catalog = catalogFor(env);
  const mode = paymentMode(env);
  return {
    keysBound: keysBound(env),
    mode,
    project: projectId(env),
    products: Object.fromEntries(catalog.map((plan) => [plan.id, plan.priceId ?? ""])),
    plans: catalog.length,
    ready: keysBound(env) && catalog.length > 0 && mode !== "setup",
  };
}
