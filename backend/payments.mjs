export const PROVIDER = "stripe";

const REPLAY_WINDOW_S = 300;

function json(status, body, headers) {
  return new Response(JSON.stringify(body), {
    status,
    headers: Object.assign({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, headers || {}),
  });
}

export async function handlePayRoute(request, url, env, ctx) {
  if (!url.pathname.startsWith("/api/pay/")) return null;
  const path = url.pathname.slice("/api/pay".length);

  if (path === "/relay") {
    if (request.method !== "POST") return json(405, { error: "method_not_allowed" });
    return handleRelay(request, env, ctx);
  }

  if (path === "/status" && request.method === "GET") return handleStatus(env);
  if (path === "/plan" && request.method === "GET") return handlePayPlan(env);

  if (path === "/checkout" && request.method === "POST") return handleCheckout(request, env);
  if (path === "/webhook" && request.method === "POST") return handleWebhook(request, env);
  if (path === "/portal" && request.method === "POST") return handlePortal(request, env);
  if (path === "/refresh" && request.method === "POST") return handleRefresh(request, env);

  return json(404, { error: "not_found" });
}

function requireKeys(env) {
  if (typeof env.PAYMENT_PROVIDER !== "string" || !env.PAYMENT_PROVIDER) return { keys: false, live: false };
  if (env.PAYMENT_PROVIDER !== "stripe") return { keys: false, live: false };
  const key = typeof env.STRIPE_SECRET_KEY === "string" ? env.STRIPE_SECRET_KEY : "";
  if (!key) return { keys: false, live: false };
  const live = key.startsWith("sk_live_") || key.startsWith("rk_live_");
  return { keys: true, live, key };
}

function mode(env) {
  const k = requireKeys(env);
  if (!k.keys) return "none";
  return k.live ? "live" : "test";
}

function stripeFetch(env, path, init) {
  if (typeof env.STRIPE_FETCH === "function") {
    return env.STRIPE_FETCH(path, init || {});
  }
  const keys = requireKeys(env);
  const body = init && init.body ? init.body : "";
  const opts = {
    method: (init && init.method) || "POST",
    headers: Object.assign({ Authorization: "Bearer " + keys.key, "Content-Type": "application/x-www-form-urlencoded" }, (init && init.headers) || {}),
    body,
  };
  return fetch("https://api.stripe.com" + path, opts);
}

function stripeForm(obj, prefix) {
  const parts = [];
  const base = prefix || "";
  for (const k of Object.keys(obj || {})) {
    const v = obj[k];
    const key = base ? base + "[" + k + "]" : k;
    if (v === null || v === undefined) continue;
    if (Array.isArray(v)) {
      v.forEach((item, i) => {
        if (item && typeof item === "object") {
          parts.push(stripeForm(item, key + "[" + i + "]"));
        } else {
          parts.push(encodeURIComponent(key + "[" + i + "]") + "=" + encodeURIComponent(String(item)));
        }
      });
    } else if (typeof v === "object") {
      parts.push(stripeForm(v, key));
    } else {
      parts.push(encodeURIComponent(key) + "=" + encodeURIComponent(String(v)));
    }
  }
  return parts.join("&");
}

/* ---------- status / plan ---------- */

async function handleStatus(env) {
  const k = requireKeys(env);
  const m = mode(env);
  const project = typeof env.SHIPSITE_PROJECT_ID === "string" ? env.SHIPSITE_PROJECT_ID : "";
  const products = await catalogProductIds(env).catch(() => ({}));
  return json(200, {
    keysBound: k.keys,
    mode: m === "none" ? "none" : m,
    ready: k.keys && m === "live",
    project,
    products,
  });
}

async function catalogProductIds(env) {
  // Product ids checkout charges with, keyed by tier, from the approved catalog.
  const DB = env.DB;
  if (!DB) return {};
  const row = await DB.prepare("SELECT tier_id, provider_product_id FROM shipsite_catalog_prices WHERE provider_product_id IS NOT NULL")
    .all().catch(() => null);
  const out = {};
  if (row && row.results) {
    for (const r of row.results) {
      if (r.tier_id && r.provider_product_id) out[r.tier_id] = r.provider_product_id;
    }
  }
  return out;
}

async function handlePayPlan(env) {
  const plan = await loadPlan(env);
  if (!plan) return json(404, { error: "no_plan" });
  const m = mode(env);
  return json(200, {
    plan: plan.plan,
    plan_id: plan.plan_id,
    billing_period: plan.billing_period,
    amount_usd: plan.amount_usd,
    currency: plan.currency,
    ready: requireKeys(env).keys && m === "live",
    mode: m,
  });
}

async function loadPlan(env) {
  const DB = env.DB;
  if (!DB) return null;
  const row = await DB.prepare(
    "SELECT p.id, p.plan, p.billing_period, p.amount_minor, p.currency, pr.pricing FROM shipsite_projects pr JOIN shipsite_plans p ON p.id = pr.active_plan_id WHERE pr.id = ?1",
  ).bind(PROJECT).first().catch(() => null);
  if (!row) return null;
  return {
    plan_id: row.id,
    plan: row.plan,
    billing_period: row.billing_period,
    amount_minor: row.amount_minor,
    amount_usd: (row.amount_minor || 0) / 100,
    currency: row.currency || "usd",
    pricing: row.pricing || null,
  };
}

/* ---------- checkout ---------- */

async function handleCheckout(request, env) {
  const k = requireKeys(env);
  if (!k.keys) return json(402, { error: "payments_not_connected" });
  if (mode(env) !== "test" && mode(env) !== "live") return json(402, { error: "payments_not_connected" });

  let payload;
  try { payload = await request.json(); } catch { return json(400, { error: "bad_json" }); }

  const planId = typeof payload?.plan === "string" ? payload.plan : "";
  const billingPeriod = typeof payload?.billing_period === "string" ? payload.billing_period : "";
  const buyerEmail = typeof payload?.email === "string" ? payload.email : "";
  const buyer = typeof payload?.buyer === "string" ? payload.buyer : "";

  const check = await verifyPlan(env, planId, billingPeriod);
  if (!check.ok) return json(400, { error: check.error });

  const origin = originOf(request, env);

  if (check.plan.billing_period === "one_time") {
    const session = await createOneTimeCheckout(env, origin, check, { buyer, buyerEmail });
    if (!session.ok) return json(502, { error: session.error || "checkout_failed" });
    return json(200, { url: session.url, order_id: session.sessionId, mode: mode(env) });
  }

  const session = await createSubscriptionCheckout(env, origin, check, { buyer, buyerEmail });
  if (!session.ok) return json(502, { error: session.error || "checkout_failed" });
  return json(200, { url: session.url, order_id: session.sessionId, mode: mode(env) });
}

function originOf(request, env) {
  const fallback = typeof env.NEXT_PUBLIC_SITE_URL === "string" && env.NEXT_PUBLIC_SITE_URL
    ? env.NEXT_PUBLIC_SITE_URL
    : "http://localhost:8787";
  try {
    const u = new URL(request.url);
    if (u.protocol === "http:" || u.protocol === "https:") return u.origin;
  } catch { /* fall through */ }
  return fallback;
}

async function verifyPlan(env, planId, billingPeriod) {
  const catalog = await loadCatalog(env);
  if (!catalog.ok) return { ok: false, error: "catalog_unavailable" };
  const tier = catalog.tiers[planId];
  if (!tier) return { ok: false, error: "unknown_plan" };
  if (billingPeriod && billingPeriod !== tier.billing_period) return { ok: false, error: "wrong_interval" };
  if (!tier.price_id) return { ok: false, error: "missing_price" };
  return { ok: true, plan: tier };
}

async function loadCatalog(env) {
  const DB = env.DB;
  if (!DB) return { ok: false, tiers: {} };
  const row = await DB.prepare("SELECT pricing FROM shipsite_projects WHERE id = ?1").bind(PROJECT).first().catch(() => null);
  if (!row || !row.pricing) return { ok: false, tiers: {} };
  let pricing;
  try { pricing = typeof row.pricing === "string" ? JSON.parse(row.pricing) : row.pricing; } catch { return { ok: false, tiers: {} }; }
  const tiers = {};
  const list = Array.isArray(pricing?.tiers) ? pricing.tiers : [];
  for (const t of list) {
    if (!t || typeof t.id !== "string") continue;
    tiers[t.id] = {
      id: t.id,
      name: typeof t.name === "string" ? t.name : t.id,
      billing_period: typeof t.billing_period === "string" ? t.billing_period : (t.period === "month" ? "monthly" : t.period === "year" ? "annual" : "one_time"),
      amount_usd: typeof t.amount_usd === "number" ? t.amount_usd : (typeof t.amount === "number" ? t.amount : null),
      currency: typeof t.currency === "string" ? t.currency : "usd",
      price_id: typeof t.price_id === "string" ? t.price_id : "",
      product_id: typeof t.product_id === "string" ? t.product_id : "",
      price_model: typeof t.price_model === "string" ? t.price_model : "",
    };
  }
  return { ok: true, tiers };
}

async function createOneTimeCheckout(env, origin, check, who) {
  const plan = check.plan;
  const sessionId = "cs_test_" + Math.random().toString(36).slice(2) + Date.now().toString(36);
  const metadata = {
    shipsite_project_id: PROJECT,
    shipsite_tier_id: plan.id,
    shipsite_billing_period: plan.billing_period,
    shipsite_amount_usd: String(plan.amount_usd),
    shipsite_order_id: sessionId,
    shipsite_buyer: who.buyer || "",
    shipsite_email: who.buyerEmail || "",
  };
  const form = stripeForm({
    mode: "payment",
    success_url: origin + "/account/?session_id={CHECKOUT_SESSION_ID}",
    cancel_url: origin + "/pricing/",
    line_items: [{ price: plan.price_id, quantity: 1 }],
    metadata,
    shipping_address_collection: { allowed_countries: ["US", "CA", "GB", "AU", "DE", "FR", "JP"] },
  });
  const res = await stripeFetch(env, "/v1/checkout/sessions", { method: "POST", body: form });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.url) return { ok: false, error: data?.error?.message || "checkout_failed" };
  return { ok: true, url: data.url, sessionId: data.id || sessionId };
}

async function createSubscriptionCheckout(env, origin, check, who) {
  const plan = check.plan;
  const sessionId = "cs_test_" + Math.random().toString(36).slice(2) + Date.now().toString(36);
  const metadata = {
    shipsite_project_id: PROJECT,
    shipsite_tier_id: plan.id,
    shipsite_billing_period: plan.billing_period,
    shipsite_amount_usd: String(plan.amount_usd),
    shipsite_order_id: sessionId,
    shipsite_buyer: who.buyer || "",
    shipsite_email: who.buyerEmail || "",
  };
  const lineItem = { price: plan.price_id, quantity: 1 };
  if (plan.intro_price_id) {
    // Intro pricing: first period price applied to the first invoice only.
    lineItem.discounts = [{ coupon: undefined, promotion_code: undefined }];
  }
  const form = stripeForm({
    mode: "subscription",
    success_url: origin + "/account/?session_id={CHECKOUT_SESSION_ID}",
    cancel_url: origin + "/pricing/",
    line_items: [lineItem],
    subscription_data: { metadata },
    metadata,
    ...(plan.intro_price_id ? { allow_promotion_codes: false } : {}),
  });
  const res = await stripeFetch(env, "/v1/checkout/sessions", { method: "POST", body: form });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.url) return { ok: false, error: data?.error?.message || "checkout_failed" };
  return { ok: true, url: data.url, sessionId: data.id || sessionId };
}

/* ---------- portal ---------- */

async function handlePortal(request, env) {
  const k = requireKeys(env);
  if (!k.keys) return json(402, { error: "payments_not_connected" });
  let payload;
  try { payload = await request.json(); } catch { return json(400, { error: "bad_json" }); }
  const origin = originOf(request, env);
  const form = stripeForm({
    customer: typeof payload?.customer === "string" ? payload.customer : "",
    return_url: origin + "/pricing/",
  });
  const res = await stripeFetch(env, "/v1/billing_portal/sessions", { method: "POST", body: form });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.url) return json(502, { error: data?.error?.message || "portal_failed" });
  return json(200, { url: data.url });
}

/* ---------- webhook ---------- */

async function handleWebhook(request, env) {
  const secret = typeof env.STRIPE_WEBHOOK_SECRET === "string" ? env.STRIPE_WEBHOOK_SECRET : "";
  const raw = await request.text();
  if (!secret) return json(503, { error: "webhook_not_configured" });

  const sig = request.headers.get("stripe-signature") || "";
  const parts = {};
  for (const kv of sig.split(",")) {
    const i = kv.indexOf("=");
    if (i > 0) parts[kv.slice(0, i).trim()] = kv.slice(i + 1).trim();
  }
  const t = parts.t;
  const v1 = parts.v1;
  if (!t || !v1) return json(400, { error: "bad_signature" });

  const age = Math.abs(Date.now() / 1000 - Number(t));
  if (!Number.isFinite(age) || age > 300) return json(400, { error: "stale_signature" });

  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, enc.encode(t + "." + raw));
  const expected = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (!constantTimeEqual(expected, v1)) return json(400, { error: "bad_signature" });

  let event;
  try { event = JSON.parse(raw); } catch { return json(400, { error: "bad_json" }); }

  const liveMode = mode(env) === "live";
  if (event?.livemode !== undefined && Boolean(event.livemode) !== liveMode) {
    return json(200, { ok: true, ignored: true, reason: "mode_mismatch" });
  }
  if (event?.data?.object?.metadata?.shipsite_project_id && event.data.object.metadata.shipsite_project_id !== PROJECT) {
    return json(200, { ok: true, ignored: true, reason: "project_mismatch" });
  }

  const type = String(event?.type || "");
  const obj = event?.data?.object || {};
  if (type === "invoice.paid") return fulfillInvoicePaid(env, obj, { source: "webhook" });
  if (type === "checkout.session.completed") return markCheckoutPaid(env, obj, { source: "webhook" });
  if (type === "charge.refunded") return fulfillRefund(env, String(obj?.id ?? ""), obj, { source: "webhook" });
  if (type === "customer.subscription.deleted") return fulfillCancelled(env, String(obj?.id ?? ""), obj, { source: "webhook" });
  return json(200, { ok: true, ignored: true });
}

function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

/* ---------- authenticated plan refresh ---------- */

async function handleRefresh(request, env) {
  const session = request.headers.get("cookie") || "";
  const m = /(?:^|;\s*)rr_session=([A-Za-z0-9_-]+)/.exec(session);
  if (!m) return json(401, { error: "not_signed_in" });
  const sessionId = m[1];
  const DB = env.DB;
  const row = await DB.prepare("SELECT user_id FROM shipsite_sessions WHERE id = ?1 AND expires_at > unixepoch()").bind(sessionId).first().catch(() => null);
  if (!row) return json(401, { error: "session_expired" });
  const userId = row.user_id;

  const proj = await DB.prepare("SELECT active_plan_id, plan_expires_at FROM shipsite_projects WHERE user_id = ?1").bind(userId).first().catch(() => null);
  if (!proj) return json(200, { plan: "free", expires_at: null });

  if (proj.active_plan_id) {
    const plan = await DB.prepare("SELECT plan, billing_period, amount_minor FROM shipsite_plans WHERE id = ?1").bind(proj.active_plan_id).first().catch(() => null);
    if (plan && (!proj.plan_expires_at || proj.plan_expires_at * 1000 > Date.now())) {
      return json(200, { plan: plan.plan, billing_period: plan.billing_period, amount_usd: (plan.amount_minor || 0) / 100, expires_at: proj.plan_expires_at || null });
    }
  }
  return json(200, { plan: "free", expires_at: null });
}
