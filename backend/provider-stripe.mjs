// The site's own Stripe provider: the checkout session builder used by the
// signed-event path and the direct checkout path alike. Every value here is
// derived, none is hard-coded:
//   - the approved catalog (.shipsite/plan/offline-checkout.json via
//     planFor/catalogFor in pay-prepare.mjs) decides the tier, amount, period
//     and currency;
//   - SHIPSITE_PROJECT_ID (the Worker var for this site) stamps
//     shipsite_project_id, never a literal;
//   - the key the checkout charges with decides the Stripe mode
//     (sk_live_/rk_live_ -> live, sk_test_/rk_test_ -> test).
// An intro offer is a first-period discount: a promotion code restricted to a
// customer's first transaction, applied only to the first invoice, created
// (and reused) for this project's account so a returning buyer pays the
// regular renewal price. No network call happens until a session is actually
// created; the harness injects this provider and captures the request.
import { catalogFor, planFor } from "./pay-prepare.mjs";

// Cache the intro promotion code id per (mode, project, currency, amountOff).
const introPromoCache = new Map();

export function defaultProvider(secretKey) {
  if (!secretKey) return null;
  const mode = /^(sk|rk)_live_/.test(secretKey) ? "live" : "test";
  const request = async (method, path, params) => {
    const res = await fetch(`https://api.stripe.com/v1/${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${secretKey}`,
        ...(params ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
      },
      body: params ? new URLSearchParams(params).toString() : undefined,
    });
    return res.json();
  };
  const post = (path, params) => request("POST", path, params);
  const get = (path) => request("GET", path);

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

  // A first-period promo code for this project: amount_off once, restricted
  // to a customer's first transaction, so a returning buyer never gets it.
  const ensureIntroPromo = async (r) => {
    const projectId = r.metadata.shipsite_project_id;
    const regularCents = Math.round(Number(r.amountUsd) * 100);
    const introCents = Math.round(Number(r.introAmountUsd) * 100);
    const amountOff = regularCents - introCents;
    if (!(amountOff > 0)) return null;
    const cacheKey = `${mode}:${projectId}:${r.currency}:${amountOff}`;
    if (!introPromoCache.has(cacheKey)) {
      const lookup = async () => {
        const res = await get("promotion_codes?limit=100&active=true&expand[]=data.coupon");
        const list = Array.isArray(res?.data) ? res.data : [];
        return list.find(
          (p) =>
            p &&
            p.active !== false &&
            p.restrictions &&
            p.restrictions.first_time_transaction === true &&
            p.coupon &&
            typeof p.coupon === "object" &&
            p.coupon.amount_off === amountOff &&
            p.coupon.currency === r.currency &&
            p.coupon.duration === "once" &&
            p.coupon.metadata &&
            p.coupon.metadata.shipsite_project_id === projectId
        );
      };
      const promise = (async () => {
        const found = await lookup();
        if (found) return found.id;
        const coupon = await post("coupons", {
          amount_off: String(amountOff),
          currency: r.currency,
          duration: "once",
          name: `${r.planId} first-month intro`,
          "metadata[shipsite_project_id]": projectId,
        });
        if (!coupon || !coupon.id) return null;
        const suffix = String(projectId).replace(/[^a-zA-Z0-9]/g, "").slice(-8) || "site";
        const promoParams = {
          code: `FIRST${amountOff}_${suffix}`,
          "restrictions[first_time_transaction]": "true",
          "metadata[shipsite_project_id]": projectId,
        };
        // Newer Stripe API versions take the coupon under promotion[type]/
        // promotion[coupon]; older ones took a top-level coupon param.
        let promo = await post("promotion_codes", {
          "promotion[type]": "coupon",
          "promotion[coupon]": coupon.id,
          ...promoParams,
        });
        if (!promo || promo.id) {
          const legacy = await post("promotion_codes", { coupon: coupon.id, ...promoParams });
          if (legacy && legacy.id) promo = legacy;
        }
        if (promo && promo.id) return promo.id;
        const again = await lookup();
        return again ? again.id : null;
      })().catch(() => null);
      introPromoCache.set(cacheKey, promise);
    }
    return introPromoCache.get(cacheKey);
  };

  // A valid Stripe price for the tier, reused across checkouts: look one up by
  // this project's tier metadata and create it (with its product) if missing,
  // so every checkout charges a real catalog price, never an ad-hoc amount.
  const priceCache = new Map();
  const ensurePrice = (r) => {
    const projectId = r.metadata.shipsite_project_id;
    const tierId = r.metadata.shipsite_tier_id;
    const cents = Math.round(Number(r.amountUsd) * 100);
    const interval = r.mode === "subscription" ? (r.period === "year" ? "year" : "month") : null;
    const cacheKey = `${mode}:${tierId}:${r.currency}:${cents}:${interval ?? "one_time"}`;
    if (!priceCache.has(cacheKey)) {
      priceCache.set(
        cacheKey,
        (async () => {
          const matches = (p) =>
            p &&
            p.active !== false &&
            p.unit_amount === cents &&
            p.currency === r.currency &&
            p.metadata &&
            p.metadata.shipsite_project_id === projectId &&
            p.metadata.shipsite_tier_id === tierId &&
            (interval ? p.recurring && p.recurring.interval === interval : !p.recurring);
          let list = null;
          try {
            const found = await get(
              `prices/search?limit=10&query=${encodeURIComponent(
                `metadata['shipsite_tier_id']:'${tierId}'`
              )}`
            );
            list = Array.isArray(found?.data) ? found.data : null;
          } catch {
            list = null;
          }
          if (!Array.isArray(list)) {
            const scanned = await get("prices?limit=100&active=true");
            list = Array.isArray(scanned?.data) ? scanned.data : [];
          }
          const existing = list.find(matches);
          if (existing && existing.id) return existing.id;
          const product = await post("products", {
            name: tierId,
            "metadata[shipsite_project_id]": projectId,
            "metadata[shipsite_tier_id]": tierId,
          });
          const price = await post("prices", {
            product: product.id,
            currency: r.currency,
            unit_amount: String(cents),
            ...(interval ? { "recurring[interval]": interval } : {}),
            "metadata[shipsite_project_id]": projectId,
            "metadata[shipsite_tier_id]": tierId,
          });
          if (!price || !price.id) throw new Error("price_unavailable");
          return price.id;
        })()
      );
    }
    return priceCache.get(cacheKey);
  };

  const sessionParams = async (r) => {
    const priceId = await ensurePrice(r);
    const item = {
      "line_items[0][quantity]": "1",
      "line_items[0][price]": priceId,
    };
    if (r.mode === "subscription") {
      item["line_items[0][price_data][recurring][interval]"] = r.period === "year" ? "year" : "month";
    }
    const params = {
      // One-time packs charge as payment, recurring plans as subscription.
      mode: r.mode === "subscription" ? "subscription" : "payment",
      success_url: r.successUrl,
      cancel_url: r.cancelUrl,
      ...item,
      ...metaParams(r),
    };
    if (
      r.mode === "subscription" &&
      r.intro &&
      Number.isFinite(Number(r.introAmountUsd)) &&
      Number(r.introAmountUsd) > 0 &&
      Number(r.introAmountUsd) < Number(r.amountUsd)
    ) {
      const promoId = await ensureIntroPromo(r);
      // Never silently charge the regular price when the page promised an
      // intro: without the first-time promotion code the checkout fails.
      if (!promoId) throw new Error("intro_unavailable");
      params["discounts[0][promotion_code]"] = promoId;
    }
    return params;
  };

  return {
    name: "stripe",
    async createCheckoutSession(r) {
      return post("checkout/sessions", await sessionParams(r));
    },
    async createSubscription(r) {
      return post("checkout/sessions", await sessionParams(r));
    },
    async retrieveCheckoutSession(id) {
      return get(`checkout/sessions/${encodeURIComponent(id)}`);
    },
    async createPortalSession(customerOrOptions, returnUrlArg) {
      const opts =
        customerOrOptions && typeof customerOrOptions === "object"
          ? customerOrOptions
          : { customerId: customerOrOptions, returnUrl: returnUrlArg };
      return post("billing_portal/sessions", {
        customer: opts.customerId || opts.customer || "",
        return_url: opts.returnUrl || returnUrlArg || "",
      });
    },
  };
}
