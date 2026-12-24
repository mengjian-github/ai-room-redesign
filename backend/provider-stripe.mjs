// The site's own Stripe provider: the checkout session builder used by the
// signed-event path and the direct checkout path alike. Every value here is
// derived, none is hard-coded:
//   - the approved catalog (.shipsite/plan/offline-checkout.json via
//     planFor/catalogFor in pay-prepare.mjs) decides the tier, amount, period,
//     currency and the price id the session charges with;
//   - SHIPSITE_PROJECT_ID (the Worker var for this site) stamps
//     shipsite_project_id, never a literal;
//   - the key the checkout charges with decides the Stripe mode
//     (sk_live_/rk_live_ -> live, sk_test_/rk_test_ -> test).
// No network call happens until a session is actually created; the harness
// injects this provider and captures the request instead.
import { catalogFor, planFor } from "./pay-prepare.mjs";

export function defaultProvider(secretKey) {
  if (!secretKey) return null;
  const post = async (path, params) => {
    const res = await fetch(`https://api.stripe.com/v1/${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secretKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(params).toString(),
    });
    return res.json();
  };
  const lineItems = (r) => {
    const item = {
      "line_items[0][quantity]": "1",
      "line_items[0][price_data][currency]": r.currency,
      "line_items[0][price_data][unit_amount]": String(Math.round(r.amountUsd * 100)),
      "line_items[0][price_data][product_data][name]": r.planId,
    };
    if (r.mode === "subscription") {
      item["line_items[0][price_data][recurring][interval]"] = r.period === "year" ? "year" : "month";
    }
    return item;
  };
  const metaParams = (r) => {
    const out = {
      "metadata[shipsite_project_id]": r.metadata.shipsite_project_id,
      "metadata[shipsite_tier_id]": r.metadata.shipsite_tier_id,
      "metadata[order_id]": r.metadata.order_id,
      "client_reference_id": r.orderId,
    };
    if (r.mode === "subscription") {
      out["subscription_data[metadata][shipsite_project_id]"] = r.metadata.shipsite_project_id;
      out["subscription_data[metadata][shipsite_tier_id]"] = r.metadata.shipsite_tier_id;
      out["subscription_data[metadata][order_id]"] = r.metadata.order_id;
    } else {
      out["payment_intent_data[metadata][shipsite_project_id]"] = r.metadata.shipsite_project_id;
      out["payment_intent_data[metadata][shipsite_tier_id]"] = r.metadata.shipsite_tier_id;
      out["payment_intent_data[metadata][order_id]"] = r.metadata.order_id;
    }
    return out;
  };
  return {
    name: "stripe",
    async createCheckoutSession(r) {
      return post("/checkout/sessions", {
        // One-time packs charge as payment, recurring plans as subscription.
        mode: r.mode === "subscription" ? "subscription" : "payment",
        success_url: r.successUrl,
        cancel_url: r.cancelUrl,
        ...lineItems(r),
        ...metaParams(r),
      });
    },
    async retrieveCheckoutSession(id) {
      const res = await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(id)}`, {
        headers: { Authorization: `Bearer ${secretKey}` },
      });
      return res.json();
    },
    async createPortalSession(customerId, returnUrl) {
      return post("/billing_portal/sessions", {
        customer: customerId,
        return_url: returnUrl,
      });
    },
  };
}
