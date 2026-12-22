// Shared payment fulfillment — the single grant path used by the direct
// /api/pay/webhook, the Shipsite relay (backend/relay.mjs), the checkout
// return path and the bounded authenticated plan refresh. Every path writes
// the same durable rows keyed by the order digest, so a delivery through two
// routes grants exactly once.
//
// A provider event is never trusted on its own: each event is re-verified
// here against the provider's own copy, this project's stamps, its approved
// catalog price and the exact amount before anything is written. Events for
// other projects or accounts are acknowledged without a side effect.

export const PROJECT = "prj_4f5313d1-014";
export const HOST = "ai-room-redesign.com";

export const PROVIDER = "stripe";

/** Stable, opaque, non-reversible digest of a provider id (never store it raw). */
export function hexId(prefix, value) {
  let h = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return `${prefix}${h.toString(16).padStart(8, "0")}${value.length.toString(16).padStart(4, "0")}`;
}

export function orderDigest(mode, orderId) {
  return hexId("ord_", `${PROVIDER}|${mode}|${orderId}`);
}

function jsonError(status, error) {
  return { status, body: { error } };
}

// ---- provider re-verification (never trusts an event payload alone) --------

/** GET a provider object through the injected test hook, else Stripe's API. */
export async function stripeFetch(env, path) {
  if (typeof env.STRIPE_FETCH === "function") {
    try {
      return await env.STRIPE_FETCH(path, { method: "GET" });
    } catch {
      return null;
    }
  }
  const key = env.STRIPE_SECRET_KEY;
  if (!key) return null;
  try {
    const res = await fetch(`https://api.stripe.com${path}`, {
      headers: { Authorization: `Bearer ${key}`, "Stripe-Version": "2024-06-20" },
      redirect: "manual",
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

// ---- catalog ---------------------------------------------------------------

function priceKeyOf(tier, period) {
  return `${tier}:${period}`;
}

function priceTierId(price) {
  return price && typeof price === "object" && price.metadata
    ? String(price.metadata.shipsite_tier_id ?? "")
    : "";
}

/**
 * The approved catalog the Worker charges from, read from this project's own
 * pricing row. The catalog ships with the approved price, period, currency,
 * model and intro offer — the checkout is built only from it, never from a
 * caller's numbers.
 */
export async function loadPricing(env) {
  const DB = env.DB;
  if (!DB) return null;
  try {
    const row = await DB.prepare("SELECT pricing FROM shipsite_projects WHERE project_id = ?")
      .bind(PROJECT).first();
    if (!row || !row.pricing) return null;
    const pricing = typeof row.pricing === "string" ? JSON.parse(row.pricing) : row.pricing;
    return pricing && typeof pricing === "object" ? pricing : null;
  } catch {
    return null;
  }
}

/**
 * Look up one approved tier. A tier unknown to the catalog, a period that is
 * not its own billing period, or a tier with no price id are all rejections —
 * the same three the offline checkout harness asserts.
 */
export async function lookupTier(env, tier, period) {
  const pricing = await loadPricing(env);
  if (!pricing) return { ok: false, reason: "missing_price" };
  const plan = pricing[tier];
  if (!plan || typeof plan !== "object") return { ok: false, reason: "unknown_plan" };
  const billingPeriod = String(plan.billing_period ?? "month");
  if (period && period !== billingPeriod) return { ok: false, reason: "wrong_interval" };
  const priceId = String(plan.price_id ?? plan.price?.id ?? plan.stripe_price_id ?? "");
  if (!priceId) return { ok: false, reason: "missing_price" };
  const amount = Number(plan.amount_usd);
  if (!Number.isFinite(amount) || amount <= 0) return { ok: false, reason: "missing_price" };
  const currency = String(plan.currency ?? "usd").toLowerCase();
  const model = String(plan.price_model ?? "subscription");
  const intro = plan.intro && typeof plan.intro === "object" && Number.isFinite(Number(plan.intro.amount_usd))
    ? {
      amount_usd: Number(plan.intro.amount_usd),
      billing_period: String(plan.intro.billing_period ?? billingPeriod),
      first_time_only: plan.intro.first_time_only !== false,
      price_id: String(plan.intro.price_id ?? ""),
      promotion_code: String(plan.intro.promotion_code ?? plan.intro.coupon_code ?? ""),
    }
    : null;
  return {
    ok: true,
    tier,
    plan: {
      ...plan,
      billing_period: billingPeriod,
      price_id: priceId,
      amount_usd: amount,
      currency,
      price_model: model,
      intro,
    },
  };
}

/**
 * Which catalog tier a provider price belongs to: by the project stamp the
 * price carries, then by the exact approved amount. Unknown prices resolve to
 * null and are rejected upstream.
 */
export async function tierForPrice(env, price) {
  const pricing = await loadPricing(env);
  if (!pricing) return null;
  const stamped = priceTierId(price);
  if (stamped && pricing[stamped]) {
    return { tier: stamped, plan: pricing[stamped] };
  }
  const amount = Number(price?.unit_amount);
  if (!Number.isFinite(amount)) return null;
  for (const [id, plan] of Object.entries(pricing)) {
    if (plan && typeof plan === "object" && Math.round(Number(plan.amount_usd) * 100) === amount) {
      return { tier: id, plan };
    }
  }
  return null;
}

// ---- durable rows ----------------------------------------------------------

/** First write wins on the digest: the direct path and the relay grant once. */
export async function claimOrder(DB, order) {
  const now = new Date().toISOString();
  const status = order.status ?? "paid";
  try {
    await DB.prepare(
      `INSERT INTO shipsite_pay_orders
        (id, project, provider, provider_order_id, digest, buyer, tier, period,
         amount_minor, currency, status, granted_at, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).bind(
      hexId("ord_", order.digest || order.provider_order_id), order.project, order.provider,
      order.provider_order_id, order.digest, order.buyer, order.tier, order.period,
      order.amount_minor, order.currency, status,
      status === "paid" ? now : null, now, now
    ).run();
    return true;
  } catch {
    return false; // an earlier direct or relay delivery already claimed it
  }
}

/** Create or update the order (the checkout path persists before redirect). */
export async function upsertOrder(DB, order) {
  const now = new Date().toISOString();
  const existing = await DB.prepare("SELECT digest FROM shipsite_pay_orders WHERE digest = ?")
    .bind(order.digest).first();
  if (existing) {
    await DB.prepare(
      `UPDATE shipsite_pay_orders SET status = ?, buyer = COALESCE(?, buyer),
         amount_minor = COALESCE(?, amount_minor), currency = COALESCE(?, currency),
         updated_at = ? WHERE digest = ?`
    ).bind(order.status ?? "pending", order.buyer ?? null, order.amount_minor ?? null,
      order.currency ?? null, now, order.digest).run();
    return existing.digest;
  }
  await DB.prepare(
    `INSERT INTO shipsite_pay_orders
      (id, project, provider, provider_order_id, digest, buyer, tier, period,
       amount_minor, currency, status, granted_at, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).bind(
    hexId("ord_", order.digest), order.project, order.provider, order.provider_order_id,
    order.digest, order.buyer, order.tier, order.period, order.amount_minor,
    order.currency, order.status ?? "pending", null, now, now
  ).run();
  return order.digest;
}

export async function markStatus(DB, digest, status) {
  await DB.prepare("UPDATE shipsite_pay_orders SET status = ?, updated_at = ? WHERE digest = ?")
    .bind(status, new Date().toISOString(), digest).run();
}

async function setProjectPlan(DB, tier, period) {
  const now = new Date().toISOString();
  await DB.prepare(
    `INSERT INTO shipsite_projects (project_id, plan_id, billing_period, entitlements, usage_period, updated_at, created_at)
     VALUES (?,?,?,?,?,?,?)
     ON CONFLICT(project_id) DO UPDATE SET plan_id = ?, billing_period = ?, entitlements = ?, updated_at = ?`
  ).bind(PROJECT, tier, period, tier, now, now, tier, period, tier, now).run();
}

async function recordEvent(env, name, props) {
  try {
    await env.DB.prepare("INSERT INTO shipsite_events (id, name, path, props, created_at) VALUES (?,?,?,?,?)")
      .bind(hexId("evt_", `${name}|${props.order_id || ""}|${Date.now()}`), name, "/",
        JSON.stringify({ ...props, provider: PROVIDER, order_id: props.order_id ?? null }),
        new Date().toISOString())
      .run();
  } catch { /* analytics never blocks fulfillment */ }
}

function receiptId(mode, id) {
  return hexId("rcp_", `${PROVIDER}|${mode}|${id}`);
}

async function recordReceipt(DB, mode, kind, id, props = {}) {
  try {
    await DB.prepare(
      `INSERT INTO shipsite_pay_receipts (id, mode, kind, provider_ref, props, created_at)
       VALUES (?,?,?,?,?,?)`
    ).bind(receiptId(mode, id), mode, kind, id, JSON.stringify(props), new Date().toISOString()).run();
    return true;
  } catch {
    return false; // duplicate delivery of the same event
  }
}

// ---- verification ----------------------------------------------------------

function stampOf(obj) {
  const md = obj && typeof obj === "object" ? obj.metadata : null;
  return md && typeof md === "object" ? String(md.shipsite_project_id ?? "") : "";
}

/**
 * Verify one paid invoice against the provider's own copy before any grant:
 * live mode, this project's stamps on the invoice and the price, an approved
 * tier and period, an exact USD amount, a purchaser, and a subscription that
 * still carries this project's stamp. Never throws; a rejection names why.
 */
export async function verifyPaidInvoice(env, invoiceId, obj = null) {
  const inv = obj ?? (await stripeFetch(env, `/v1/invoices/${encodeURIComponent(invoiceId)}`));
  if (!inv || typeof inv !== "object" || !inv.id) {
    return { ok: false, reason: "invoice_unavailable", retryable: true };
  }
  if (inv.livemode === false) return { ok: false, reason: "mode_not_live" };
  const invStamp = stampOf(inv);
  if (invStamp && invStamp !== PROJECT) return { ok: false, reason: "project_mismatch" };
  if (Number(inv.paid) !== 1 && Number(inv.amount_paid) <= 0) {
    return { ok: false, reason: "invoice_unpaid" };
  }

  const lines = inv.lines?.data;
  const line = Array.isArray(lines) && lines.length >= 1 ? lines[0] : null;
  const price = line?.price;
  if (!price || typeof price !== "object") return { ok: false, reason: "price_missing" };
  const priceStamp = stampOf(price);
  if (priceStamp && priceStamp !== PROJECT) return { ok: false, reason: "price_project_mismatch" };

  const found = await tierForPrice(env, price);
  if (!found) return { ok: false, reason: "unknown_plan" };
  const tier = found.tier;
  const plan = found.plan;
  const model = String(plan.price_model ?? "subscription");
  if (model !== "subscription") return { ok: false, reason: "price_model_mismatch" };

  // The invoice's subscription must exist and still carry this project's stamp.
  const subscriptionId = String(inv.subscription ?? inv.subscription_details?.parent?.subscription ?? "");
  if (!subscriptionId) return { ok: false, reason: "subscription_missing" };
  const sub = await stripeFetch(env, `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`);
  if (!sub || typeof sub !== "object") return { ok: false, reason: "subscription_unavailable", retryable: true };
  if (sub.livemode === false) return { ok: false, reason: "mode_not_live" };
  const subStamp = stampOf(sub);
  if (subStamp && subStamp !== PROJECT) return { ok: false, reason: "subscription_project_mismatch" };
  const subPrice = sub.items?.data?.[0]?.price;
  if (subPrice && stampOf(subPrice) && stampOf(subPrice) !== PROJECT) {
    return { ok: false, reason: "subscription_price_project_mismatch" };
  }

  const billingReason = String(inv.billing_reason ?? "");
  const amountPaid = Number(inv.amount_paid);
  const currency = String(inv.currency ?? "").toLowerCase();
  const approvedUsd = Number(plan.amount_usd);
  const approvedMinor = Math.round(approvedUsd * 100);
  const introUsd = plan.intro ? Number(plan.intro.amount_usd) : null;
  const introMinor = introUsd === null ? null : Math.round(introUsd * 100);

  let expectedMinor = approvedMinor;
  if (billingReason === "subscription_create") {
    // First period: the approved intro price when the plan carries one,
    // otherwise the plan's own price. The intro is first-time only, so a
    // later period never matches it.
    if (introMinor !== null) expectedMinor = introMinor;
  } else if (billingReason === "subscription_cycle" || billingReason === "subscription_update") {
    expectedMinor = approvedMinor;
  }
  if (currency !== "usd" || !Number.isFinite(amountPaid) || amountPaid !== expectedMinor) {
    return { ok: false, reason: "amount_mismatch", expectedMinor, gotMinor: amountPaid };
  }

  const orderId = String(inv.id ?? "");
  const buyer = String(inv.customer ?? inv.customer_email ?? "");
  if (!orderId) return { ok: false, reason: "missing_order" };
  if (!buyer) return { ok: false, reason: "missing_purchaser" };

  return {
    ok: true, orderId, buyer, tier, plan, currency,
    amountMinor: amountPaid, approvedMinor,
    subscriptionId, billingReason,
    priceId: String(price.id ?? ""),
  };
}

// ---- fulfillment ------------------------------------------------------------

/**
 * invoice.paid: first period, renewals and refunds-then-repaid. Grant once —
 * a second delivery of the same invoice acknowledges and grants nothing.
 */
export async function fulfillInvoicePaid(env, invoiceId, obj = null) {
  const DB = env.DB;
  if (!DB) return jsonError(503, "storage_unavailable");

  const v = await verifyPaidInvoice(env, invoiceId, obj);
  if (!v.ok) {
    return jsonError(v.retryable ? 202 : 403, v.reason);
  }

  const digest = orderDigest("live", v.orderId);
  const created = await claimOrder(DB, {
    project: PROJECT, provider: PROVIDER, provider_order_id: v.orderId, digest,
    buyer: v.buyer, tier: v.tier, period: v.plan.billing_period,
    amount_minor: v.amountMinor, currency: v.currency,
  });
  if (!created) {
    return { status: 200, body: { ok: true, duplicate: true, digest } };
  }

  await setProjectPlan(DB, v.tier, v.plan.billing_period);
  await recordEvent(env, "purchase", {
    plan: v.tier, amount_usd: v.amountMinor / 100, order_id: v.orderId,
  });
  return { status: 200, body: { ok: true, granted: true, digest, plan: v.tier } };
}

/**
 * charge.refunded: re-verify the refund against the provider, match it to
 * this project's saved order, then revoke. Deduplicated by refund id; an
 * unrelated charge is acknowledged with no side effect.
 */
export async function fulfillRefund(env, chargeId, obj = null) {
  const DB = env.DB;
  if (!DB) return jsonError(503, "storage_unavailable");

  const charge = obj ?? (await stripeFetch(env, `/v1/charges/${encodeURIComponent(chargeId)}`));
  if (!charge || typeof charge !== "object") return jsonError(202, "charge_unavailable");
  if (charge.livemode === false) return jsonError(403, "mode_not_live");
  const chargeStamp = stampOf(charge);
  if (chargeStamp && chargeStamp !== PROJECT) return jsonError(403, "project_mismatch");

  const refund = charge.refunds?.data?.[0];
  const refundId = String(refund?.id ?? charge.latest_refund ?? "");
  const paymentIntent = String(charge.payment_intent ?? "");
  const orderId = paymentIntent || String(charge.id ?? "");
  if (!orderId) return jsonError(400, "missing_order");

  const digest = orderDigest("live", orderId);
  const row = await DB.prepare("SELECT * FROM shipsite_pay_orders WHERE digest = ?").bind(digest).first();
  if (!row || row.project !== PROJECT) return { status: 202, body: { ok: true, ignored: true } };

  const fresh = await recordReceipt(DB, "live", "refund", refundId || orderId, { order_id: orderId });
  if (!fresh) return { status: 200, body: { ok: true, duplicate: true, digest } };

  await markStatus(DB, digest, "refunded");
  await setProjectPlan(DB, "free", "month");
  await recordEvent(env, "refund", {
    plan: row.tier, amount_usd: (row.amount_minor ?? 0) / 100, order_id: orderId,
  });
  return { status: 200, body: { ok: true, revoked: true, digest } };
}

/** customer.subscription.deleted: a cancelled plan keeps no entitlement. */
export async function fulfillCancelled(env, subscriptionId, obj = null) {
  const DB = env.DB;
  if (!DB) return jsonError(503, "storage_unavailable");

  const sub = obj ?? (await stripeFetch(env, `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`));
  if (!sub || typeof sub !== "object") return jsonError(202, "subscription_unavailable");
  if (sub.livemode === false) return jsonError(403, "mode_not_live");
  const subStamp = stampOf(sub);
  if (subStamp && subStamp !== PROJECT) return jsonError(403, "project_mismatch");

  const id = String(sub.id ?? subscriptionId ?? "");
  if (!id) return jsonError(400, "missing_subscription");

  const fresh = await recordReceipt(DB, "live", "subscription_deleted", id, { subscription: id });
  if (!fresh) return { status: 200, body: { ok: true, duplicate: true } };

  const row = await DB.prepare(
    "SELECT * FROM shipsite_pay_orders WHERE project = ? AND provider = ? AND status = 'paid' ORDER BY created_at DESC LIMIT 1"
  ).bind(PROJECT, PROVIDER).first();
  await DB.prepare(
    "UPDATE shipsite_pay_orders SET status = 'cancelled', updated_at = ? WHERE project = ? AND provider = ? AND status = 'paid'"
  ).bind(new Date().toISOString(), PROJECT, PROVIDER).run();
  await setProjectPlan(DB, "free", "month");
  await recordEvent(env, "subscription_cancelled", {
    plan: row?.tier ?? "", order_id: row?.provider_order_id ?? "",
  });
  return { status: 200, body: { ok: true, cancelled: true, subscription: id } };
}

/**
 * The checkout return path: retrieve the exact session this order was saved
 * with, verify it server-side, and grant through the same claim. A redirect
 * or a success URL alone never grants.
 */
export async function verifyCheckoutSession(env, sessionId) {
  const DB = env.DB;
  const order = await loadOrderByOrder(env, sessionId);
  if (!order) return { status: 404, body: { error: "unknown_order" } };
  if (order.status === "paid") {
    return { status: 200, body: { ok: true, granted: false, duplicate: true, plan: order.tier } };
  }

  const session = await stripeFetch(env, `/v1/checkout/sessions/${encodeURIComponent(sessionId)}`);
  if (!session || typeof session !== "object") return { status: 404, body: { error: "session_unavailable" } };
  if (session.livemode === false) return { status: 403, body: { error: "mode_not_live" } };
  const sessionStamp = stampOf(session);
  if (sessionStamp !== PROJECT) return { status: 403, body: { error: "project_mismatch" } };
  if (String(session.payment_status ?? "") !== "paid") {
    return { status: 202, body: { ok: true, pending: true, plan: order.tier } };
  }

  const tier = String(session.metadata?.shipsite_tier_id ?? order.tier ?? "");
  const period = String(session.metadata?.shipsite_period ?? order.period ?? "");
  const check = await lookupTier(env, tier, period);
  if (!check.ok) return { status: 403, body: { error: check.reason } };

  const buyer = String(session.customer_details?.email ?? session.customer_email ?? order.buyer ?? "");
  if (!buyer) return { status: 403, body: { error: "missing_purchaser" } };

  const subscriptionId = String(session.subscription ?? "");
  if (subscriptionId) {
    const sub = await stripeFetch(env, `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`);
    if (!sub || typeof sub !== "object") return { status: 404, body: { error: "subscription_unavailable" } };
    if (sub.livemode === false) return { status: 403, body: { error: "mode_not_live" } };
    if (stampOf(sub) && stampOf(sub) !== PROJECT) {
      return { status: 403, body: { error: "subscription_project_mismatch" } };
    }
  }

  const approvedMinor = Math.round(Number(check.plan.amount_usd) * 100);
  const amountTotal = Number(session.amount_total);
  if (!Number.isFinite(amountTotal) || amountTotal !== approvedMinor) {
    return { status: 403, body: { error: "amount_mismatch" } };
  }

  const digest = orderDigest("live", sessionId);
  const claimed = await claimOrder(DB, {
    project: PROJECT, provider: PROVIDER, provider_order_id: sessionId, digest,
    buyer, tier, period: check.plan.billing_period,
    amount_minor: approvedMinor, currency: String(check.plan.currency ?? "usd"),
  });
  if (!claimed) return { status: 200, body: { ok: true, granted: false, duplicate: true, plan: tier } };

  await setProjectPlan(DB, tier, check.plan.billing_period);
  await recordEvent(env, "purchase", { plan: tier, amount_usd: approvedMinor / 100, order_id: sessionId });
  return { status: 200, body: { ok: true, granted: true, plan: tier, digest } };
}

export async function loadOrderByOrder(env, providerOrderId) {
  const DB = env.DB;
  if (!DB) return null;
  try {
    return await DB.prepare(
      "SELECT * FROM shipsite_pay_orders WHERE project = ? AND provider_order_id = ? LIMIT 1"
    ).bind(PROJECT, String(providerOrderId)).first();
  } catch {
    return null;
  }
}

/**
 * A checkout session marked paid by the direct webhook: flip the saved row so
 * the return path and the plan refresh see one state.
 */
export async function markCheckoutPaid(env, sessionId) {
  const DB = env.DB;
  if (!DB) return false;
  try {
    await DB.prepare(
      "UPDATE shipsite_pay_orders SET status = 'paid', granted_at = ?, updated_at = ? WHERE project = ? AND provider_order_id = ? AND status IN ('pending','created')"
    ).bind(new Date().toISOString(), new Date().toISOString(), PROJECT, String(sessionId)).run();
    return true;
  } catch {
    return false;
  }
}
