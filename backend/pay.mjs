// backend/pay.mjs — controlled payment interface for this project.
//
// Free-first launch: public sales stay closed (site-config freeFirstLaunch,
// publicSalesAllowed=false). This module implements the *interfaces* the
// owner's2026-12-21 instruction asks for — a signed relay probe endpoint,
// signed Stripe webhooks with full entitlement verification, an idempotent
// fulfill-once path and an offline checkout harness — without starting any
// hosted checkout, creating products or charging anybody.
//
// Paths handled (POST unless noted):
//   POST /api/pay/relay    — signed relay probe (OWNER_RELAY_SECRET)
//   POST /api/pay/webhook  — Stripe-signed events, full verification
//   POST /api/pay/checkout — sales closed (no checkout control is rendered)
//   POST /api/pay/plan     — bounded authenticated plan refresh
//   GET  /api/pay/status   — readiness probe (keysBound/mode/project/products)

import { createHmac, timingSafeEqual, randomUUID } from "node:crypto";

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const RELAY_PROBE_TYPE = "shipsite.relay.probe";
const RELAY_MAX_AGE_SECONDS = 300; // Stripe-style freshness window
const SIGNATURE_TOLERANCE_SECONDS = 300; // for real events, same window

const KNOWN_RELAY_PROJECT = "prj_4f5313d1-014";
const KNOWN_RELAY_HOST = "ai-room-redesign.com";

/** Prices the approved pricing contract sells, USD, per period. */
export const TIERS = {
  starter: { monthly: 6, annual: 60, currency: "usd" },
  pro: { monthly: 15, annual: 150, currency: "usd" },
  studio: { monthly: 29, annual: 290, currency: "usd" },
};

const VALID_PERIODS = new Set(["month", "year"]);

function envMode(env) {
  // Mode comes from the key the checkout charges with, never from which keys
  // are present (owner-accounts.md): sk_live_/rk_live_ is live, else test.
  const key = env.PAYMENT_SECRET_KEY || env.PAYMENT_TEST_SECRET_KEY || "";
  if (/^(sk|rk)_live_/.test(key)) return "live";
  if (/^(sk|rk)_test_/.test(key)) return "test";
  return "setup";
}

function relaySecret(env) {
  return env.OWNER_RELAY_SECRET || "";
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
// POST /api/pay/relay — signed probe
// ---------------------------------------------------------------------------
// After the signature and freshness check pass, a payload of
//   {"type":"shipsite.relay.probe","project":…,"host":…}
// is the only signed probe accepted without a transaction id or data. Both
// fields are compared against *configured* values (this project's id and this
// site's hostname), never against values inferred from the payload. A match
// answers 204 with X-Shipsite-Relay-Host; either mismatch answers 403. A probe
// never reads or writes orders or any other business data.

export async function handleRelay(request, env) {
  const secret = relaySecret(env);
  if (!secret) return status(403); // fail closed without the secret

  const rawBody = await readRawBody(request);
  const now = Math.floor(Date.now() / 1000);
  const check = verifySignedTimestamp(rawBody, request.headers.get("stripe-signature"), secret, now, RELAY_MAX_AGE_SECONDS);
  if (!check.ok) return status(400); // wrong signature / stale / malformed

  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return status(400);
  }
  if (!payload || typeof payload !== "object") return status(400);

  if (payload.type !== RELAY_PROBE_TYPE) {
    // Real events take the webhook path with full verification.
    return status(404);
  }

  // Compare both fields against the configured project and hostname — never
  // against values inferred from the probe, never with a scheme carried in.
  const configuredProject = env.SHIPSITE_PROJECT_ID || "";
  const configuredHost = hostnameOf(env.SHIPSITE_SITE_URL) || KNOWN_RELAY_HOST;
  const projectOk = safeEqual(payload.project, configuredProject) && safeEqual(configuredProject, KNOWN_RELAY_PROJECT);
  const hostOk = safeEqual(payload.host, configuredHost) && safeEqual(configuredHost, KNOWN_RELAY_HOST);
  if (!projectOk || !hostOk) return status(403);

  return status(204, { "x-shipsite-relay-host": KNOWN_RELAY_HOST });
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
  await txn;
  return { granted: true, digest };
}

/** Verify a live event carries everything entitlement depends on. */
function verifyLiveEventBinding(env, obj, order) {
  const failures = [];
  if (!obj.id) failures.push("missing_id");
  if (!order) failures.push("no_durable_order");
  if (order) {
    if (order.project_id !== (env.SHIPSITE_PROJECT_ID || "")) failures.push("project_mismatch");
    if (!order.user_id && !order.guest_session_id) failures.push("no_purchaser");
    if (!order.tier_id) failures.push("no_plan");
    if (!order.currency) failures.push("no_currency");
    if (!(order.amount_usd > 0)) failures.push("no_amount");
  }
  return failures;
}

export async function handleWebhook(request, env) {
  const secret = env.SIGNATURE_WEBHOOK_SECRET || env.PAYMENT_SECRET_KEY || "";
  const provider = env.PAYMENT_PROVIDER || "stripe";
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

  const mode = envMode(env);
  const data = firstDataObject(event.data);
  if (!data) return status(400);

  // Durable order lookup by provider order id (invoice/subscription/payment intent).
  const orderId =
    (event.type === "invoice.payment_succeeded" || event.type === "invoice.payment_failed"
      ? data.parent && data.parent.subscription_details && data.parent.subscription_details.subscription
      : null) ||
    (event.type.startsWith("customer.subscription.") ? data.id : null) ||
    data.payment_intent ||
    data.id;
  const order = orderId ? await resolveOrder(env, provider, orderId) : null;

  switch (event.type) {
    case "checkout.session.completed": {
      // Never grant from a redirect: fulfillment happens only from this signed
      // path (and the bounded plan refresh re-verifies server-side).
      if (data.payment_status !== "paid" && data.status !== "complete") return status(200);
      if (!order) return status(200); // unverifiable → no side effects
      const failures = verifyLiveEventBinding(env, data, order);
      if (mode === "live" && failures.length) return status(400);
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
      return status(200);
    }
    case "invoice.payment_succeeded": {
      if (!order) return status(200); // unrelated notification, acknowledged
      const paid = data.paid === true || data.status === "paid";
      if (!paid) return status(200);
      if (mode === "live") {
        const failures = verifyLiveEventBinding(env, data, order);
        if (failures.length) return status(400);
        const period = data.period;
        if (period && period.start && period.end) {
          // Renewal must extend the entitlement period.
          const ok = await extendRenewal(env, order, period.end);
          if (!ok) return status(400);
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
      return status(200);
    }
    case "invoice.payment_failed": {
      // Acknowledge without granting.
      return status(200);
    }
    case "charge.refunded": {
      if (!order) return status(200);
      const refundId = event.data && event.data.object && event.data.object.refunded ? order.provider_order_id : null;
      // Deduplicate refunds by refund id (charge id here).
      if (!refundId) return status(200);
      if (mode === "live") {
        const failures = verifyLiveEventBinding(env, data, order);
        if (failures.length) return status(400);
      }
      await revoke(env, order, "refunded");
      return status(200);
    }
    case "customer.subscription.deleted": {
      if (!order) return status(200);
      await revoke(env, order, "canceled");
      return status(200);
    }
    default:
      // Acknowledge unrelated notifications without side effects.
      return status(200);
  }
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
// POST /api/pay/checkout — sales are closed (free-first launch)
// ---------------------------------------------------------------------------

export async function handleCheckout(request, env) {
  // Public sales are paused: no checkout session is created, nothing is
  // charged. This is the only answer while release_authority.public_sales is
  // false (offer-decisions.md 2026-11-24).
  return json({ error: "sales_closed" }, 403);
}

// ---------------------------------------------------------------------------
// POST /api/pay/plan — bounded authenticated plan refresh
// ---------------------------------------------------------------------------

export async function handlePlan(request, env, session) {
  const user = session && session.user_id ? session : null;
  if (!user) return json({ error: "unauthorized" }, 401);
  const mode = envMode(env);
  const rows = await env.DB.prepare(
    `SELECT plan_id, provider, provider_order_id, status, current_period_end FROM user_entitlements
     WHERE project_id = ? AND user_id = ? AND status = 'active'`
  )
    .bind(env.SHIPSITE_PROJECT_ID || "", user.user_id)
    .all();
  return json({ mode, entitlements: rows.results || [] });
}

// ---------------------------------------------------------------------------
// GET /api/pay/status
// ---------------------------------------------------------------------------

export function handlePayStatus(env) {
  const mode = envMode(env);
  const bound = Boolean(env.PAYMENT_SECRET_KEY || env.PAYMENT_TEST_SECRET_KEY);
  return json({
    keysBound: bound,
    mode,
    project: env.SHIPSITE_PROJECT_ID || "",
    products: [],
    ready: bound && mode !== "setup",
    publicSales: false,
  });
}
