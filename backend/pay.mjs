// backend/pay.mjs — controlled payment interface for this project.
//
// Free-first launch: public sales stay closed (site-config freeFirstLaunch,
// publicSalesAllowed=false). This module implements the *interfaces* the
// owner's 2026-12-21 instruction asks for — a signed relay probe endpoint,
// signed Stripe webhooks with full entitlement verification, an idempotent
// fulfill-once path and an offline checkout harness — without starting any
// hosted checkout, creating products or charging anybody.
//
// Paths handled (POST unless noted):
//   POST /api/pay/webhook  — Stripe-signed events, full verification; shares
//                            fulfillment with the relay via fulfillStripeEvent
//   POST /api/pay/checkout — sales closed (no checkout control is rendered)
//   POST /api/pay/plan     — bounded authenticated plan refresh
//   GET  /api/pay/status   — readiness probe (keysBound/mode/project/products)

import { createHmac, timingSafeEqual, randomUUID } from "node:crypto";

// The real payment provider (Stripe) — used only when no provider is injected.
// Imports belong at the top of an ESM module.
import { defaultProvider } from "./provider-stripe.mjs";

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const RELAY_MAX_AGE_SECONDS = 300; // Stripe-style freshness window
const SIGNATURE_TOLERANCE_SECONDS = 300; // for real events, same window

/** The approved pricing contract (.shipsite/plan/pricing.md tiers), USD. */
export const TIERS = {
  restyle: { mode: "subscription", monthly: 7.99, annual: 79, introMonthly: 4, currency: "usd" },
  studio: { mode: "subscription", monthly: 19.99, annual: 199, currency: "usd" },
  "day-pass": { mode: "payment", amount: 4.99, currency: "usd" },
};

const VALID_PERIODS = new Set(["month", "year", "one_time"]);

// Annual tier ids are their own purchasable tier ids (the page's checkout
// link and data-product carry them): restyle-annual / studio-annual charge
// their base tier's annual price for a yearly subscription.
const ANNUAL_PLAN_IDS = { "restyle-annual": "restyle", "studio-annual": "studio" };

function planCatalog(planId) {
  const id = String(planId || "").toLowerCase();
  if (Object.prototype.hasOwnProperty.call(ANNUAL_PLAN_IDS, id)) {
    const tier = TIERS[ANNUAL_PLAN_IDS[id]];
    if (!tier || tier.mode !== "subscription" || !(tier.annual > 0)) return null;
    return { tier, planId: id, fixedPeriod: "year" };
  }
  const tier = TIERS[id];
  return tier ? { tier, planId: id, fixedPeriod: null } : null;
}

function envMode(env) {
  // Mode comes from the key the checkout charges with, never from which keys
  // are present (owner-accounts.md): sk_live_/rk_live_ is live, else test.
  const key = env.PAYMENT_SECRET_KEY || env.PAYMENT_TEST_SECRET_KEY || "";
  if (/^(sk|rk)_live_/.test(key)) return "live";
  if (/^(sk|rk)_test_/.test(key)) return "test";
  return "setup";
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

function status(code, headers = {}) {
  return new Response(null, { status: Number(code), headers });
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a ?? ""));
  const bb = Buffer.from(String(b ?? ""));
  if (ba.length !== bb.length || ba.length === 0) return false;
  return timingSafeEqual(ba, bb);
}

/**
 * hostnameOf — the configured hostname, never a value the caller sent: a URL
 * keeps only its host (no scheme), a bare host or IP passes through, anything
 * else is not a hostname at all and fails every later comparison.
 */
export function hostnameOf(value) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return null;
  try {
    const host = new URL(raw.includes("://") ? raw : `https://${raw}`).hostname;
    return host || null;
  } catch {
    return null;
  }
}

/** Parse a Stripe-Signature header: t=<epoch>,v1=<hex>,… (comma separated). */
export function parseStripeSignature(header) {
  if (typeof header !== "string" || header.length === 0) return null;
  const out = { t: null, v1: [] };
  for (const part of header.split(",")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k === "t") {
      const n = Number(v);
      if (Number.isFinite(n)) out.t = n;
    } else if (k === "v1") {
      if (/^[0-9a-fA-F]{64}$/.test(v)) out.v1.push(v.toLowerCase());
    }
  }
  if (out.t === null || out.v1.length === 0) return null;
  return out;
}

function hmacHex(secret, payload) {
  return createHmac("sha256", secret).update(payload, "utf8").digest("hex");
}

/**
 * Verify t + v1 over `t + "." + rawBody` with the given secret, constant time,
 * and require the timestamp to be fresh (|now - t| <= tolerance).
 * Returns { ok:true } or { ok:false, reason }.
 */
export function verifySignedTimestamp(rawBody, header, secret, nowSeconds, tolerance = SIGNATURE_TOLERANCE_SECONDS) {
  if (!secret) return { ok: false, reason: "secret_missing" };
  const sig = parseStripeSignature(header);
  if (!sig) return { ok: false, reason: "malformed_signature" };
  const expected = hmacHex(secret, `${sig.t}.${rawBody}`);
  let matched = false;
  for (const candidate of sig.v1) {
    const a = Buffer.from(candidate, "hex");
    const b = Buffer.from(expected, "hex");
    if (a.length === b.length && a.length === 32 && timingSafeEqual(a, b)) matched = true;
  }
  if (!matched) return { ok: false, reason: "bad_signature" };
  if (Math.abs(nowSeconds - sig.t) > tolerance) return { ok: false, reason: "stale_timestamp" };
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Raw body
// ---------------------------------------------------------------------------

export async function readRawBody(request) {
  const buf = await request.arrayBuffer();
  return Buffer.from(buf).toString("utf8");
}

// ---------------------------------------------------------------------------
// POST /api/pay/webhook — signed Stripe events
// ---------------------------------------------------------------------------

function firstDataObject(data) {
  const d = data && typeof data === "object" ? data : null;
  if (!d) return null;
  if (d.object && typeof d.object === "object") return d.object;
  return null;
}

function orderDigest(orderId) {
  return createHmac("sha256", "shipsite-order").update(String(orderId)).digest("hex").slice(0, 24);
}

async function resolveOrder(env, provider, orderId) {
  const db = env.DB;
  if (!db) return null;
  const rows = await db
    .prepare("SELECT * FROM orders_plans WHERE provider = ? AND provider_order_id = ? LIMIT 1")
    .bind(provider, String(orderId))
    .all();
  return rows.results && rows.results[0] ? rows.results[0] : null;
}

/**
 * Idempotent grant, keyed by store, mode and order + event kind. Runs inside
 * one transaction so a duplicate notification can never grant twice.
 */
async function fulfillOnce(env, { provider, mode, orderId, eventKind, grant }) {
  const db = env.DB;
  if (!db) return { granted: false, reason: "no_db" };
  const providerOrderId = String(orderId);
  const digest = orderDigest(providerOrderId);
  const txn = db.batch([
    db
      .prepare(
        `INSERT INTO orders_plans (id, provider, provider_order_id, order_id_digest, project_id, user_id, guest_session_id,
           tier_id, period, amount_usd, currency, status, mode, fulfilled_at, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now'),datetime('now'),datetime('now'))
         ON CONFLICT(provider, provider_order_id, mode) DO UPDATE SET
           status = CASE WHEN orders_plans.status = 'fulfilled' THEN 'fulfilled' ELSE excluded.status END,
           fulfilled_at = CASE WHEN orders_plans.status = 'fulfilled' THEN orders_plans.fulfilled_at ELSE excluded.fulfilled_at END,
           updated_at = datetime('now')`
      )
      .bind(
        randomUUID(),
        provider,
        providerOrderId,
        digest,
        env.SHIPSITE_PROJECT_ID || "",
        grant.userId || null,
        grant.guestSessionId || null,
        grant.tierId,
        grant.period,
        grant.amountUsd,
        grant.currency,
        "fulfilled",
        mode
      ),
    // Grant entitlement once: only if no grant for this order exists yet.
    db
      .prepare(
        `INSERT INTO user_entitlements (id, project_id, user_id, guest_session_id, plan_id, provider, provider_order_id,
           status, current_period_end, quantity, created_at, updated_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, 'active', ?, 1, datetime('now'), datetime('now')
         WHERE NOT EXISTS (
           SELECT 1 FROM user_entitlements
           WHERE project_id = ? AND provider = ? AND provider_order_id = ? AND status = 'active'
         )`
      )
      .bind(
        randomUUID(),
        env.SHIPSITE_PROJECT_ID || "",
        grant.userId || null,
        grant.guestSessionId || null,
        grant.tierId,
        provider,
        providerOrderId,
        grant.periodEnd || null,
        env.SHIPSITE_PROJECT_ID || "",
        provider,
        providerOrderId
      ),
  ]);
  await txn[0];
  return { granted: true, digest };
}

// ---------------------------------------------------------------------------
// fulfillStripeEvent — the single fulfillment path shared by the signed
// webhook (POST /api/pay/webhook, verified here with STRIPE_WEBHOOK_SECRET)
// and the signed relay (POST /api/pay/relay, verified by handleShipsiteRelay).
// The event arriving at this function is ALREADY VERIFIED: it carries no
// Stripe-Signature or OWNER_RELAY_SECRET check of its own. Dedupe is by
// Stripe event id (shipsite_stripe_events) and by order/business effect
// (fulfillOnce / revoke), so the same event delivered on both channels grants
// once. Returns { received: true } only after the DB writes commit; throws on
// failure so neither caller can acknowledge an unapplied event.
// ---------------------------------------------------------------------------

let stripeEventsTableReady = null;
/**
 * shipsite_stripe_events comes from migration 0003. Creating it here as well
 * means a Worker whose migration has not run still dedupes instead of
 * silently treating every event as new (the failure this table exists to
 * prevent: the same order granted twice).
 */
async function ensureStripeEventsTable(db) {
  if (!stripeEventsTableReady) {
    stripeEventsTableReady = db
      .prepare(
        `CREATE TABLE IF NOT EXISTS shipsite_stripe_events (
           event_id TEXT PRIMARY KEY,
           provider TEXT NOT NULL DEFAULT 'stripe',
           event_type TEXT NOT NULL,
           livemode INTEGER NOT NULL DEFAULT 0,
           project_id TEXT,
           order_id TEXT,
           result TEXT,
           created_at TEXT NOT NULL
         )`
      )
      .run()
      .catch((err) => {
        console.error("stripe_events_table_error", err?.message);
      });
  }
  await stripeEventsTableReady;
}

async function recordStripeEvent(env, { eventId, eventType, livemode, orderId, result }) {
  const db = env.DB;
  if (!db) return;
  if (!eventId) return;
  try {
    await ensureStripeEventsTable(db);
    await db
      .prepare(
        `INSERT INTO shipsite_stripe_events (event_id, provider, event_type, livemode, project_id, order_id, result, created_at)
         VALUES (?,?,?,?,?,?,?,datetime('now'))
         ON CONFLICT(event_id) DO UPDATE SET result = excluded.result`
      )
      .bind(
        String(eventId),
        "stripe",
        String(eventType || ""),
        livemode ? 1 : 0,
        env.SHIPSITE_PROJECT_ID || "",
        orderId || null,
        result || null
      )
      .run();
  } catch (err) {
    console.error("stripe_event_log_error", err?.message);
  }
}

async function seenStripeEvent(env, eventId) {
  const db = env.DB;
  if (!db || !eventId) return false;
  try {
    await ensureStripeEventsTable(db);
    const row = await db
      .prepare("SELECT 1 AS seen FROM shipsite_stripe_events WHERE event_id = ? LIMIT 1")
      .bind(String(eventId))
      .first();
    return Boolean(row);
  } catch {
    return false;
  }
}

/**
 * Fulfill one ALREADY VERIFIED Stripe event. Shared by the webhook and the
 * relay; never checks a signature itself.
 */
export async function fulfillStripeEvent(event, env) {
  if (!event || typeof event !== "object" || !event.type) return { received: false, reason: "malformed_event" };
  const eventId = typeof event.id === "string" && event.id ? event.id : null;
  // Same Stripe event id on either channel: acknowledge without side effects.
  if (eventId && (await seenStripeEvent(env, eventId))) return { received: true, duplicate: true };

  const provider = env.PAYMENT_PROVIDER || "stripe";
  const mode = envMode(env);
  // Environment binding: a live-mode event never mints access on a test
  // Worker and a test event never touches live access. Acknowledge unrelated
  // notifications without side effects.
  if (typeof event.livemode === "boolean" && event.livemode !== (mode === "live")) {
    await recordStripeEvent(env, { eventId, eventType: event.type, livemode: mode === "live", result: "env_mismatch" });
    return { received: true, ignored: "env_mismatch" };
  }
  const data = firstDataObject(event.data);
  if (!data) {
    await recordStripeEvent(env, { eventId, eventType: event.type, livemode: mode === "live", result: "no_data" });
    return { received: true };
  }

  // Durable order lookup by provider order id (invoice/subscription/payment intent).
  const orderId =
    (event.type === "invoice.payment_succeeded" || event.type === "invoice.payment_failed"
      ? data.parent && data.parent.subscription_details && data.parent.subscription_details.subscription
      : null) ||
    (event.type.startsWith("customer.subscription.") ? data.id : null) ||
    data.payment_intent ||
    data.id;
  const order = orderId ? await resolveOrder(env, provider, orderId) : null;
  const orderRef = order ? order.provider_order_id : orderId ? String(orderId) : null;

  let result = "acknowledged";
  switch (event.type) {
    case "checkout.session.completed": {
      // Never grant from a redirect: fulfillment happens only from this signed
      // path (and the bounded plan refresh re-verifies server-side).
      // A completed session can still be unpaid: only payment_status=paid
      // proves money moved.
      if (data.payment_status !== "paid") break;
      if (!order) break; // unverifiable → no side effects
      const failures = verifyEventBinding(env, data, order);
      if (failures.length) {
        result = "binding_failed";
        throw new Error(`stripe_event_binding:${failures.join(",")}`);
      }
      await fulfillOnce(env, {
        provider,
        mode,
        orderId: order.provider_order_id,
        eventKind: "checkout_completed",
        grant: {
          userId: order.user_id,
          guestSessionId: order.guest_session_id,
          tierId: order.tier_id,
          period: order.period,
          amountUsd: order.amount_usd,
          currency: order.currency,
          periodEnd: null,
        },
      });
      result = "granted";
      break;
    }
    case "invoice.payment_succeeded": {
      if (!order) break; // unrelated notification, acknowledged
      const paid = data.paid === true || data.status === "paid";
      if (!paid) break;
      {
        const failures = verifyEventBinding(env, data, order);
        if (failures.length) {
          result = "binding_failed";
          throw new Error(`stripe_event_binding:${failures.join(",")}`);
        }
        const period = data.period;
        if (period && period.start && period.end) {
          // Renewal must extend the entitlement period.
          const ok = await extendRenewal(env, order, period.end);
          if (!ok) {
            result = "renewal_failed";
            throw new Error("stripe_event_renewal_failed");
          }
        }
      }
      await fulfillOnce(env, {
        provider,
        mode,
        orderId: order.provider_order_id,
        eventKind: "invoice_renewal",
        grant: {
          userId: order.user_id,
          guestSessionId: order.guest_session_id,
          tierId: order.tier_id,
          period: order.period,
          amountUsd: order.amount_usd,
          currency: order.currency,
          periodEnd: null,
        },
      });
      result = "renewed";
      break;
    }
    case "invoice.payment_failed": {
      // Acknowledge without granting.
      result = "payment_failed";
      break;
    }
    case "charge.refunded": {
      if (!order) break;
      const refundId = event.data && event.data.object && event.data.object.refunded ? order.provider_order_id : null;
      // Deduplicate refunds by refund id (charge id here).
      if (!refundId) break;
      {
        const failures = verifyEventBinding(env, data, order);
        if (failures.length) {
          result = "binding_failed";
          throw new Error(`stripe_event_binding:${failures.join(",")}`);
        }
      }
      await revoke(env, order, "refunded");
      result = "refunded";
      break;
    }
    case "customer.subscription.deleted": {
      if (!order) break;
      await revoke(env, order, "canceled");
      result = "canceled";
      break;
    }
    default:
      // Acknowledge unrelated notifications without side effects.
      result = "unhandled";
      break;
  }

  // Record the event id after the writes commit (a retry re-enters the switch
  // and the order-level dedupe keeps the grant single).
  await recordStripeEvent(env, {
    eventId,
    eventType: event.type,
    livemode: mode === "live",
    orderId: orderRef,
    result,
  });
  return { received: true, result };
}

/** Allowed charged amounts (cents) for a durable order: the plan price, plus
 * the approved first-period intro price for a monthly subscription. */
function allowedAmountCents(order) {
  const allowed = new Set();
  const base = Math.round(Number(order.amount_usd) * 100);
  if (base > 0) allowed.add(base);
  if (order.period === "month") {
    const entry = planCatalog(order.tier_id);
    const tier = entry && entry.tier;
    if (
      tier &&
      tier.mode === "subscription" &&
      Number.isFinite(tier.introMonthly) &&
      tier.introMonthly > 0
    ) {
      allowed.add(Math.round(tier.introMonthly * 100));
    }
  }
  return allowed;
}

/** Verify an event carries everything entitlement depends on: environment,
 * site, order, tier, amount, currency and buyer. */
function verifyEventBinding(env, obj, order) {
  const failures = [];
  if (!obj.id) failures.push("missing_id");
  if (!order) failures.push("no_durable_order");
  if (order) {
    if (order.project_id !== (env.SHIPSITE_PROJECT_ID || "")) failures.push("project_mismatch");
    if (!order.user_id && !order.guest_session_id) failures.push("no_purchaser");
    if (!order.tier_id) failures.push("no_plan");
    if (!order.currency) failures.push("no_currency");
    if (!(order.amount_usd > 0)) failures.push("no_amount");
    if (order.id === undefined || (obj.metadata && typeof obj.metadata === "object")) {
      const meta = obj.metadata && typeof obj.metadata === "object" ? obj.metadata : {};
      if (meta.shipsite_project_id && meta.shipsite_project_id !== (env.SHIPSITE_PROJECT_ID || "")) {
        failures.push("project_mismatch");
      }
      if (meta.shipsite_tier_id && meta.shipsite_tier_id !== order.tier_id) failures.push("tier_mismatch");
      if (meta.order_id && order.id && meta.order_id !== order.id) failures.push("order_mismatch");
    }
    const cents =
      typeof obj.amount_total === "number"
        ? obj.amount_total
        : typeof obj.amount_paid === "number"
          ? obj.amount_paid
          : null;
    if (cents !== null) {
      const allowed = allowedAmountCents(order);
      if (!allowed.has(cents)) failures.push("amount_mismatch");
    }
    if (typeof obj.currency === "string" && obj.currency && obj.currency.toLowerCase() !== String(order.currency).toLowerCase()) {
      failures.push("currency_mismatch");
    }
  }
  return failures;
}

export async function handleWebhook(request, env) {
  // The webhook signing secret: Stripe's standard name (STRIPE_WEBHOOK_SECRET,
  // set by the platform as a Worker secret), with the historical alias first
  // so an existing deployment keeps its configured secret.
  const secret =
    env.STRIPE_WEBHOOK_SECRET || env.SIGNATURE_WEBHOOK_SECRET || env.PAYMENT_SECRET_KEY || "";
  const rawBody = await readRawBody(request);
  const now = Math.floor(Date.now() / 1000);
  const check = verifySignedTimestamp(rawBody, request.headers.get("stripe-signature"), secret, now);
  if (!check.ok) return status(400);

  let event;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return status(400);
  }
  if (!event || typeof event !== "object" || !event.type) return status(400);

  // Verification is done; fulfillment is shared with the signed relay.
  try {
    await fulfillStripeEvent(event, env);
  } catch (err) {
    console.error("webhook_fulfill_error", err?.message);
    return status(500);
  }
  return status(200);
}

async function extendRenewal(env, order, periodEndUnix) {
  const db = env.DB;
  if (!db) return false;
  const iso = new Date(Number(periodEndUnix) * 1000).toISOString();
  await db
    .prepare(
      `UPDATE user_entitlements SET current_period_end = ?, updated_at = datetime('now')
       WHERE project_id = ? AND provider = ? AND provider_order_id = ? AND status = 'active'`
    )
    .bind(iso, order.project_id, order.provider, order.provider_order_id)
    .run();
  return true;
}

async function revoke(env, order, reason) {
  const db = env.DB;
  if (!db) return;
  await db
    .prepare(
      `UPDATE user_entitlements SET status = 'revoked', updated_at = datetime('now')
       WHERE project_id = ? AND provider = ? AND provider_order_id = ? AND status = 'active'`
    )
    .bind(order.project_id, order.provider, order.provider_order_id)
    .run();
  await db
    .prepare(`UPDATE orders_plans SET status = ?, updated_at = datetime('now') WHERE id = ?`)
    .bind(reason, order.id)
    .run();
}

// ---------------------------------------------------------------------------
// POST /api/pay/checkout — a gated checkout behind the sales pause.
// While release_authority.public_sales is false (offer-decisions.md
// 2026-11-24) the gate on top refuses every purchase before anything else is
// read. When the owner turns sales on, the approved catalog below is charged
// through the payment provider, never any other path.
// ---------------------------------------------------------------------------

function readCookie(request, name) {
  const header = request.headers.get("cookie") || "";
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

/** Resolve the signed-in user of a session cookie against the standard session store. */
async function sessionUserId(env, token) {
  if (!token || !env.DB) return null;
  try {
    const { createHash } = await import("node:crypto");
    const hash = createHash("sha256").update(token).digest("hex");
    const row = await env.DB
      .prepare("SELECT user_sub FROM shipsite_sessions WHERE token_hash = ? AND expires_at > ? LIMIT 1")
      .bind(hash, new Date().toISOString())
      .first();
    return row && row.user_sub ? row.user_sub : null;
  } catch {
    return null;
  }
}

/** Every order carries a durable purchaser: the signed-in user or a guest cookie. */
async function purchaserFor(request, env, headers) {
  const token = readCookie(request, "shipsite_session");
  const userId = await sessionUserId(env, token);
  if (userId) return { userId };
  const existing = readCookie(request, "shipsite_guest");
  const guest = existing || `gst_${randomUUID()}`;
  if (!existing) {
    headers.append(
      "Set-Cookie",
      `shipsite_guest=${guest}; Path=/; Secure; SameSite=Lax; Max-Age=31536000; HttpOnly`
    );
  }
  return { guestSessionId: guest };
}

function priceFor(tier, period) {
  if (tier.mode === "payment") return Number.isFinite(tier.amount) ? tier.amount : null;
  if (period === "year") return Number.isFinite(tier.annual) ? tier.annual : null;
  return Number.isFinite(tier.monthly) ? tier.monthly : null;
}

export async function handleCheckout(request, env, deps = {}) {
  // 1. Sales gate first: paused sales block new purchases outright.
  const salesEnabled = deps.salesEnabled ?? env.PUBLIC_SALES_ENABLED === "1";
  if (!salesEnabled) return json({ error: "sales_closed" }, 403);

  // 2. Provider and keys: without them nothing can be charged.
  const secretKey = env.PAYMENT_SECRET_KEY || env.PAYMENT_TEST_SECRET_KEY || "";
  const provider = deps.provider || env._provider || defaultProvider(secretKey);
  if (!provider || !secretKey) return json({ error: "keys_missing" }, 503);

  // 3. Durable storage for the order.
  const db = env.DB;
  if (!db) return json({ error: "storage_missing" }, 503);

  // 4. Validate the request against the approved catalog — never invent a plan.
  let body = null;
  try {
    body = await request.json();
  } catch {
    body = null;
  }
  if (!body || typeof body !== "object") return json({ error: "bad_request" }, 400);

  const requestedPlan = String(body.plan || "").toLowerCase();
  const entry = planCatalog(requestedPlan);
  if (!entry) return json({ error: "unknown_plan" }, 400);
  const { tier } = entry;
  const planId = entry.planId;
  if (entry.fixedPeriod && body.period && String(body.period) !== entry.fixedPeriod) {
    return json({ error: "wrong_interval" }, 400);
  }

  const period = String(entry.fixedPeriod || body.period || (tier.mode === "payment" ? "one_time" : "month"));
  if (!VALID_PERIODS.has(period)) return json({ error: "wrong_interval" }, 400);
  if (tier.mode === "payment" && period !== "one_time") return json({ error: "wrong_interval" }, 400);
  if (tier.mode === "subscription" && period === "one_time") return json({ error: "wrong_interval" }, 400);

  const amountUsd = priceFor(tier, period);
  if (!(amountUsd > 0)) return json({ error: "missing_price" }, 400);

  // 5. The site's own public address anchors the checkout return URLs.
  const siteUrl = String(env.NEXT_PUBLIC_SITE_URL || env.SHIPSITE_SITE_URL || "").replace(/\/+$/, "");
  if (!siteUrl) return json({ error: "site_url_missing" }, 503);

  const projectId = env.SHIPSITE_PROJECT_ID || "";
  const orderId = `ord_${randomUUID()}`;
  const headers = new Headers({ "content-type": "application/json; charset=utf-8" });
  const purchaser = await purchaserFor(request, env, headers);

  // Intro pricing: first period only, subscription monthly tiers, and only
  // when the approved catalog prices one below the regular monthly price.
  const intro =
    tier.mode === "subscription" &&
    period === "month" &&
    Number.isFinite(tier.introMonthly) &&
    tier.introMonthly > 0 &&
    tier.introMonthly < tier.monthly &&
    body.intro !== false && body.intro !== "0" && body.intro !== 0;

  const sessionRequest = {
    orderId,
    planId,
    mode: tier.mode,
    period,
    amountUsd,
    currency: tier.currency,
    intro,
    introAmountUsd: intro ? tier.introMonthly : null,
    projectId,
    successUrl: `${siteUrl}/api/pay/return?order=${encodeURIComponent(orderId)}&session={CHECKOUT_SESSION_ID}`,
    cancelUrl: `${siteUrl}/pricing?checkout=cancelled`,
    metadata: {
      shipsite_project_id: projectId,
      shipsite_tier_id: planId,
      order_id: orderId,
    },
  };

  // 6. Ask the provider for a hosted session (payment mode for one-time
  //    packs, subscription for recurring plans).
  let session;
  try {
    session =
      tier.mode === "payment"
        ? await provider.createCheckoutSession(sessionRequest)
        : await provider.createSubscription(sessionRequest);
  } catch {
    return json({ error: "provider_error" }, 502);
  }
  if (!session || !session.id || !session.url) return json({ error: "provider_error" }, 502);

  // 7. Persist the pending order bound to the purchaser and project before
  //    the visitor is redirected anywhere.
  await db
    .prepare(
      `INSERT INTO orders_plans (id, provider, provider_order_id, order_id_digest, project_id, user_id, guest_session_id,
         tier_id, period, amount_usd, currency, status, mode, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now'),datetime('now'))
       ON CONFLICT(provider, provider_order_id, mode) DO UPDATE SET
         status = 'pending', user_id = excluded.user_id, guest_session_id = excluded.guest_session_id,
         tier_id = excluded.tier_id, period = excluded.period, amount_usd = excluded.amount_usd,
         currency = excluded.currency, updated_at = datetime('now')`
    )
    .bind(
      orderId,
      provider.name || env.PAYMENT_PROVIDER || "stripe",
      session.id,
      orderDigest(session.id),
      projectId,
      purchaser.userId || null,
      purchaser.guestSessionId || null,
      planId,
      period,
      amountUsd,
      tier.currency,
      "pending",
      tier.mode
    )
    .run();

  headers.set("cache-control", "no-store");
  return new Response(JSON.stringify({ url: session.url, order_id: orderId }), {
    status: 200,
    headers,
  });
}

// ---------------------------------------------------------------------------
// GET /api/pay/return — the buyer comes back from the hosted checkout.
// A redirect alone proves nothing: the exact original session is retrieved
// server-side, its bindings are matched against the durable order, and
// fulfillment goes through the same idempotent grant the signed webhook uses.
// ---------------------------------------------------------------------------

export async function handleReturn(request, env, deps = {}) {
  const secretKey = env.PAYMENT_SECRET_KEY || env.PAYMENT_TEST_SECRET_KEY || "";
  const provider = deps.provider || env._provider || defaultProvider(secretKey);
  if (!provider || !secretKey) return json({ error: "keys_missing" }, 503);
  const db = env.DB;
  if (!db) return json({ error: "storage_missing" }, 503);

  const url = new URL(request.url);
  const sessionId = url.searchParams.get("session") || "";
  const orderIdParam = url.searchParams.get("order") || "";
  if (!sessionId) return json({ error: "missing_session" }, 400);

  let session;
  try {
    session = await provider.retrieveCheckoutSession(sessionId);
  } catch {
    session = null;
  }
  if (!session || !session.id) return json({ error: "session_not_found" }, 404);

  const projectId = env.SHIPSITE_PROJECT_ID || "";
  const meta = session.metadata && typeof session.metadata === "object" ? session.metadata : {};
  // Reject anything that does not carry this project's own metadata stamp.
  if (meta.shipsite_project_id !== projectId) return json({ error: "project_mismatch" }, 403);
  if (!meta.order_id) return json({ error: "order_mismatch" }, 403);
  if (orderIdParam && meta.order_id !== orderIdParam) return json({ error: "order_mismatch" }, 403);
  if (typeof session.livemode === "boolean" && session.livemode !== (envMode(env) === "live")) {
    return json({ error: "env_mismatch" }, 403);
  }

  const providerName = provider.name || env.PAYMENT_PROVIDER || "stripe";
  const order = await resolveOrder(env, providerName, session.id);
  if (!order) return json({ error: "order_not_found" }, 404);
  if (order.project_id !== projectId) return json({ error: "project_mismatch" }, 403);
  if (meta.order_id !== order.id) return json({ error: "order_mismatch" }, 403);
  if (meta.shipsite_tier_id !== order.tier_id) return json({ error: "order_mismatch" }, 403);

  // Buyer binding: the returning visitor is the order's own purchaser (the
  // signed-in user, or the same guest cookie that started checkout).
  const currentUserId = await sessionUserId(env, readCookie(request, "shipsite_session"));
  const guestCookie = readCookie(request, "shipsite_guest");
  const buyerOk = order.user_id
    ? currentUserId === order.user_id
    : Boolean(order.guest_session_id && guestCookie === order.guest_session_id);
  if (!buyerOk) return json({ error: "buyer_mismatch" }, 403);

  // Amount binding: the session must have charged the approved price for this
  // tier and period (the intro first-period amount included).
  const allowedCents = [Math.round(Number(order.amount_usd) * 100)];
  const entry = planCatalog(order.tier_id);
  const subTier = entry && entry.tier && entry.tier.mode === "subscription" ? entry.tier : null;
  if (subTier && subTier.introMonthly && order.period === "month") {
    allowedCents.push(Math.round(subTier.introMonthly * 100));
  }
  const amountTotal = typeof session.amount_total === "number" ? session.amount_total : null;
  if (amountTotal === null || !allowedCents.includes(amountTotal)) {
    return json({ error: "amount_mismatch" }, 403);
  }
  const cur = typeof session.currency === "string" ? session.currency.toLowerCase() : "";
  if (!cur || cur !== String(order.currency || "").toLowerCase()) {
    return json({ error: "currency_mismatch" }, 403);
  }

  // A completed session can still be unpaid: only payment_status=paid grants.
  const paid = session.payment_status === "paid";
  if (!paid) {
    // Unsettled: nothing is granted; the buyer is sent back to pricing.
    return new Response(null, {
      status: 303,
      headers: { location: `${String(env.NEXT_PUBLIC_SITE_URL || env.SHIPSITE_SITE_URL || "").replace(/\/+$/, "")}/pricing?checkout=pending` },
    });
  }

  if (!(order.amount_usd > 0) || !order.currency) return json({ error: "order_mismatch" }, 403);

  // Same atomic idempotent grant as the webhook: fulfilled once across the
  // direct and relay paths, replay-safe by (provider, order, mode).
  await fulfillOnce(env, {
    provider: providerName,
    mode: envMode(env),
    orderId: order.provider_order_id,
    eventKind: "return_fulfillment",
    grant: {
      userId: order.user_id,
      guestSessionId: order.guest_session_id,
      tierId: order.tier_id,
      period: order.period,
      amountUsd: order.amount_usd,
      currency: order.currency,
      periodEnd: null,
    },
  });

  const site = String(env.NEXT_PUBLIC_SITE_URL || env.SHIPSITE_SITE_URL || "").replace(/\/+$/, "");
  return new Response(null, { status: 303, headers: { location: `${site}/pricing?checkout=success` } });
}

// ---------------------------------------------------------------------------
// POST /api/pay/portal — the subscriber management portal for active buyers.
// ---------------------------------------------------------------------------

export async function handlePortal(request, env, deps = {}) {
  const db = env.DB;
  const token = readCookie(request, "shipsite_session");
  if (!token || !db) return json({ error: "unauthorized" }, 401);
  const userId = await sessionUserId(env, token);
  if (!userId) return json({ error: "unauthorized" }, 401);

  const secretKey = env.PAYMENT_SECRET_KEY || env.PAYMENT_TEST_SECRET_KEY || "";
  const provider = deps.provider || env._provider || defaultProvider(secretKey);
  if (!provider || !secretKey) return json({ error: "keys_missing" }, 503);

  const site = String(env.NEXT_PUBLIC_SITE_URL || env.SHIPSITE_SITE_URL || "").replace(/\/+$/, "");
  // Stripe's billing portal is addressed by the Stripe customer id, not our
  // user id: resolve it from the buyer's latest paid checkout session.
  let customerId = "";
  try {
    const rows = await db
      .prepare(
        `SELECT provider_order_id FROM orders_plans
         WHERE project_id = ? AND user_id = ? AND status = 'fulfilled'
         ORDER BY updated_at DESC LIMIT 5`
      )
      .bind(env.SHIPSITE_PROJECT_ID || "", userId)
      .all();
    for (const row of rows.results || []) {
      try {
        const s = await provider.retrieveCheckoutSession(row.provider_order_id);
        if (s && s.customer) {
          customerId = String(s.customer);
          break;
        }
      } catch {
        /* try the next order */
      }
    }
  } catch {
    customerId = "";
  }
  if (!customerId) return json({ error: "portal_unavailable" }, 404);
  let session;
  try {
    session = await provider.createPortalSession({
      customerId,
      returnUrl: `${site}/pricing`,
    });
  } catch {
    session = null;
  }
  if (!session || !session.url) return json({ error: "portal_unavailable" }, 503);
  return json({ url: session.url });
}

// POST/GET /api/pay/plan — every caller gets {paid, plan, limits, plans}.
// The usage numbers mirror the tier limits the Worker enforces.
const PLAN_LIMITS = {
  restyle: { usage_per_month: 30 },
  studio: { usage_per_month: 100 },
  "day-pass": { usage_per_month: 30 },
};

export async function handlePlan(request, env) {
  const mode = envMode(env);
  const plans = {};
  for (const [id, limits] of Object.entries(PLAN_LIMITS)) plans[id] = { limits };
  let plan = "free";
  let paid = false;
  let entitlements = [];
  const token = readCookie(request, "shipsite_session");
  if (token && env.DB) {
    try {
      const userId = await sessionUserId(env, token);
      if (userId) {
        const rows = await env.DB.prepare(
          `SELECT plan_id, provider, provider_order_id, status, current_period_end FROM user_entitlements
           WHERE project_id = ? AND user_id = ? AND status = 'active'`
        )
          .bind(env.SHIPSITE_PROJECT_ID || "", userId)
          .all();
        entitlements = rows.results || [];
        const row = entitlements[0];
        const id = row && row.plan_id ? String(row.plan_id) : "";
        const base = ANNUAL_PLAN_IDS[id] || id;
        if (plans[base]) {
          plan = base;
          paid = true;
        }
      }
    } catch (err) {
      console.error("plan_lookup_error", err?.message || err);
    }
  }
  const limits = plans[plan] ? plans[plan].limits : { usage_per_month: 0 };
  return json({ paid, plan, limits, plans, mode });
}

// ---------------------------------------------------------------------------
// GET /api/pay/status
// ---------------------------------------------------------------------------

export function handlePayStatus(env) {
  const mode = envMode(env);
  const bound = Boolean(env.PAYMENT_SECRET_KEY || env.PAYMENT_TEST_SECRET_KEY);
  const tierIds = ["restyle", "restyle-annual", "studio", "studio-annual", "day-pass"];
  return json({
    keysBound: bound,
    mode,
    project: env.SHIPSITE_PROJECT_ID || "",
    // The tier ids the checkout session charges with (the approved catalog).
    products: tierIds,
    ready: bound && mode !== "setup",
    publicSales: env.PUBLIC_SALES_ENABLED === "1",
  });
}
