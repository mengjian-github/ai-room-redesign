// Controlled payments along the original payment item: checkout, return,
// signed webhook and POST /api/pay/relay. Nothing here starts a charge on
// its own; a redirect proves nothing (owner-accounts.md: "a success URL …
// alone proves nothing" — never grant from redirect).

import { CURRENCY, findTier, priceFor, resolveOffer } from './pay-catalog.mjs';

const STALE_MS = 5 * 60 * 1000;          // signature freshness window
const PASS_SECONDS = 24 * 60 * 60;       // 24-Hour Pass length
const ALLOWED_INTENTS = new Set(['payment_intent.succeeded']);
const ALLOWED_INVOICES = new Set(['invoice.paid', 'invoice.payment_succeeded']);
const ALLOWED_REFUNDS = new Set(['charge.refunded']);

const json = (body, status = 200, headers = {}) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
const fail = (status, code) => json({ ok: false, error: code }, status);

// ---------- key, mode and project ----------

const LIVE_KEY = (key) => /^sk_live_|^rk_live_|^pk_live_/.test(String(key || ''));

export function paymentMode(env) {
  const key = env.PAYMENT_SECRET_KEY || env.PAYMENT_PUBLISHABLE_KEY || '';
  const ready = Boolean(env.DB && key && env.SHIPSITE_PROJECT_ID);
  return ready ? (LIVE_KEY(key) ? 'live' : 'test') : 'setup';
}

function priceKey(mode) {
  return mode === 'live' ? 'PAYMENT_SECRET_KEY' : 'PAYMENT_TEST_SECRET_KEY';
}

async function stripeFetch(env, path, init = {}) {
  const key = env[priceKey(paymentMode(env))];
  if (!key) throw new Error('payment_key_missing');
  const response = await fetch('https://api.stripe.com/v1' + path, {
    ...init,
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      ...(init.headers || {}),
    },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(body?.error?.message || 'stripe_error');
    error.stripe = { status: response.status, code: body?.error?.code, type: body?.error?.type };
    throw error;
  }
  return body;
}

// ---------- durable order ----------

const orderId = () => `ord_${crypto.randomUUID()}`;
const now = () => Math.floor(Date.now() / 1000);
const cents = (usd) => Math.round(Number(usd) * 100);
const digest = async (value) => {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value ?? '')));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
};

// ---------- GET /api/pay/status ----------

export async function payStatus(env) {
  const mode = paymentMode(env);
  if (mode === 'setup' || !env.DB) {
    return json({ keysBound: false, mode: mode === 'setup' ? 'setup' : mode, project: env.SHIPSITE_PROJECT_ID || '', products: {} });
  }
  const products = {};
  for (const tier of (await import('./pay-catalog.mjs')).TIERS) {
    const price = priceFor(tier, null, env);
    products[tier.id] = price.error ? null : price.price_id;
  }
  return json({
    keysBound: true,
    mode,
    project: env.SHIPSITE_PROJECT_ID || '',
    products,
  });
}

// ---------- POST /api/pay/checkout ----------

function sessionOrigin(url) {
  return url.origin;
}

export async function checkout(request, env) {
  const url = new URL(request.url);
  const mode = paymentMode(env);
  if (mode !== 'live') return fail(409, 'sales_closed');
  const origin = sessionOrigin(url);
  const plan = (url.searchParams.get('plan') || '').toLowerCase();
  const tier = findTier(plan);
  const price = priceFor(tier, null, env);
  if (price.error) return fail(400, price.error);
  const offer = resolveOffer(tier, url.searchParams.get('offer'), env);
  if (!offer.ok) return fail(400, offer.error);
  const chosen = offer.offer ? offer.price : price;

  const id = orderId();
  const customer_email = url.searchParams.get('email') || undefined;
  const created = now();
  await env.DB.prepare(
    'INSERT INTO orders (id, tier, status, provider, period, amount_usd, currency, project_id, user_id, mode, price_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).bind(id, tier.id, 'pending', 'stripe', chosen.period, chosen.amount_usd, CURRENCY,
    env.SHIPSITE_PROJECT_ID || null, null, chosen.mode, chosen.price_id, created, created).run();

  const meta = {
    shipsite_project_id: env.SHIPSITE_PROJECT_ID || '',
    shipsite_tier_id: tier.id,
    shipsite_order_id: id,
    shipsite_mode: chosen.mode,
  };
  const metaForm = Object.entries(meta).map(([k, v]) => `metadata[${k}]=${encodeURIComponent(v)}`);
  const lineItems = [`price_data[0][currency]=${CURRENCY}`,
    `price_data[0][unit_amount]=${cents(chosen.amount_usd)}`,
    `price_data[0][product_data][name]=${encodeURIComponent(tier.name)}`,
    ...metaForm.map((entry) => entry.replace(/^metadata\[/, 'price_data[0][metadata]['))];
  const base = {
    'success_url': `${origin}/?checkout=success&plan=${encodeURIComponent(tier.id)}&order=${encodeURIComponent(id)}`,
    'cancel_url': `${origin}/?checkout=canceled&plan=${encodeURIComponent(tier.id)}&order=${encodeURIComponent(id)}`,
    'metadata[shipsite_order_id]': id,
    'metadata[shipsite_project_id]': meta.shipsite_project_id,
    'metadata[shipsite_tier_id]': tier.id,
    'metadata[shipsite_mode]': chosen.mode,
  };

  let session;
  if (chosen.mode === 'subscription') {
    const params = new URLSearchParams({
      mode: 'subscription',
      'line_items[0][price]': chosen.price_id,
      'line_items[0][quantity]': '1',
      ...base,
    });
    if (customer_email) params.set('customer_email', customer_email);
    session = await stripeFetch(env, '/checkout/sessions', { method: 'POST', body: params });
  } else {
    const params = new URLSearchParams({
      mode: 'payment',
      'line_items[0][quantity]': '1',
      ...Object.fromEntries(lineItems.map((entry) => {
        const [key, ...rest] = entry.split('=');
        return [key, rest.join('=')];
      })),
      ...base,
    });
    if (customer_email) params.set('customer_email', customer_email);
    session = await stripeFetch(env, '/checkout/sessions', { method: 'POST', body: params });
  }

  await env.DB.prepare('UPDATE orders SET stripe_session_id=?, customer_id=?, updated_at=? WHERE id=?')
    .bind(session.id, session.customer || null, now(), id).run();
  return json({ ok: true, order_id: id, checkout_url: session.url, mode });
}

// ---------- return from the provider: verify, never grant ----------

export async function checkoutReturn(request, env) {
  const url = new URL(request.url);
  const mode = paymentMode(env);
  if (mode !== 'live') return fail(409, 'sales_closed');
  const orderIdParam = url.searchParams.get('order');
  const order = orderIdParam
    ? await env.DB.prepare('SELECT * FROM orders WHERE id=?').bind(orderIdParam).first()
    : null;
  if (!order) return fail(404, 'order_not_found');
  if (order.stripe_session_id) {
    const session = await stripeFetch(env, `/checkout/sessions/${encodeURIComponent(order.stripe_session_id)}`);
    if (session.payment_status === 'paid') {
      return json({ ok: true, verified: true, order_id: order.id, plan: order.tier, mode: session.mode });
    }
    if (session.status === 'expired') return json({ ok: true, verified: false, order_id: order.id, reason: 'expired' });
  }
  return json({ ok: true, verified: false, order_id: order.id, reason: 'pending' });
}

// ---------- signature verification (webhook + relay) ----------

function safeEqual(a, b) {
  const left = new TextEncoder().encode(String(a));
  const right = new TextEncoder().encode(String(b));
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) diff |= left[i] ^ right[i];
  return diff === 0;
}

export async function verifyStripeSignature(rawBody, header, secret) {
  if (!secret) return false;                       // fail closed
  const parts = String(header || '').split(',').map((part) => part.trim());
  const timestamp = parts.find((part) => part.startsWith('t='))?.slice(2);
  const signatures = parts.filter((part) => part.startsWith('v1=')).map((part) => part.slice(3));
  if (!timestamp || signatures.length === 0 || !/^\d{1,15}$/.test(timestamp)) return false;
  const age = Math.abs(now() - Number(timestamp));
  if (age > STALE_MS / 1000) return false;
  const encoded = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', encoded, new TextEncoder().encode(`${timestamp}.${rawBody}`));
  const expected = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return signatures.some((candidate) => safeEqual(candidate, expected));
}

// ---------- fulfillment: one grant, whichever path carries the event ----------

async function recordEvent(env, provider, orderKey, kind, eventId, status, detail) {
  const result = await env.DB.prepare(
    'INSERT INTO fulfillment_events (provider, order_key, event_kind, event_id, status, detail, created_at) VALUES (?,?,?,?,?,?,?)',
  ).bind(provider, orderKey, kind, eventId, status, detail ? String(detail).slice(0, 500) : null, now()).run();
  return result?.meta?.changes !== 0;
}

// One atomic, idempotent grant: the first writer moves the order to granted
// and every later replay of any path finds it already granted.
async function grantOnce(env, { orderKey, tier, period, buyer, mode, eventId, kind }) {
  const fresh = await recordEvent(env, 'stripe', orderKey, kind, eventId, 'applied', null);
  if (!fresh) return { granted: false, replay: true };
  const until = period === null || period === undefined
    ? new Date(Date.now() + PASS_SECONDS * 1000).toISOString()
    : new Date(Date.now() + (period === 'year' ? 365 : 30) * 86400 * 1000).toISOString();
  await env.DB.batch([
    env.DB.prepare(
      'UPDATE orders SET status=?, fulfillment_state=?, entitlement_until=?, customer_id=COALESCE(customer_id,?), updated_at=? WHERE id=?',
    ).bind('granted', 'granted', until, buyer || null, now(), orderKey),
    env.DB.prepare(
      'INSERT INTO entitlement_grants (provider, order_key, subject, entitlement_until, granted_at) VALUES (?,?,?,?,?) ' +
      'ON CONFLICT(provider, order_key, subject) DO UPDATE SET entitlement_until=excluded.entitlement_until',
    ).bind('stripe', orderKey, buyer || 'guest', until, now()),
  ]);
  return { granted: true, entitlement_until: until, plan: tier, mode };
}

async function fulfillOrder(env, orderKey, eventId, kind, buyer) {
  const order = await env.DB.prepare('SELECT * FROM orders WHERE id=?').bind(orderKey).first();
  if (!order) return { error: 'order_not_found' };
  if (order.refunded_at) return { error: 'already_refunded' };
  if (order.fulfillment_state === 'granted') return { granted: false, replay: true, plan: order.tier };
  const tier = findTier(order.tier);
  if (!tier) return { error: 'unknown_plan' };
  return grantOnce(env, {
    orderKey, tier: tier.id, period: tier.billing_period === 'none' ? null : tier.billing_period,
    buyer, mode: order.mode || tier.mode, eventId, kind,
  });
}

async function refundOrder(env, orderKey, eventId, refundId, amountRefunded) {
  const already = await env.DB.prepare(
    'SELECT status FROM fulfillment_events WHERE provider=? AND event_kind=? AND event_id=?',
  ).bind('stripe', 'charge.refunded', eventId).first();
  if (already) return { refunded: false, replay: true };
  const order = await env.DB.prepare('SELECT * FROM orders WHERE id=?').bind(orderKey).first();
  if (!order) return { error: 'order_not_found' };
  if (order.status === 'refunded') return { refunded: false, replay: true };
  const detail = JSON.stringify({ refund_id: refundId, amount_refunded: amountRefunded });
  const fresh = await recordEvent(env, 'stripe', orderKey, 'charge.refunded', eventId, 'applied', detail);
  if (!fresh) return { refunded: false, replay: true };
  await env.DB.prepare('UPDATE orders SET status=?, refunded_at=?, fulfillment_state=?, updated_at=? WHERE id=?')
    .bind('refunded', new Date().toISOString(), 'refunded', now(), orderKey).run();
  await env.DB.prepare('DELETE FROM entitlement_grants WHERE provider=? AND order_key=?')
    .bind('stripe', orderKey).run();
  return { refunded: true, refund_id: refundId, order_id: orderKey };
}

// ---------- business events (mode, project, order, buyer, plan, money) ----------

function moneyMatch(order, amountUsd, currency) {
  if (!order) return false;
  const expected = cents(order.amount_usd ?? -1);
  const got = Number(amountUsd);
  const gotCurrency = String(currency || '').toLowerCase();
  return Number.isFinite(got) && got === expected && gotCurrency === CURRENCY
    && String(order.currency || CURRENCY).toLowerCase() === CURRENCY;
}

async function handleBusinessEvent(env, event) {
  const type = String(event?.type || '');
  const data = event?.data?.object || {};
  const project = event?.livemode === true
    ? data?.metadata?.shipsite_project_id
    : undefined;
  // Live-only: a test event can never grant a live entitlement.
  if (event?.livemode !== true) return { status: 'ignored', reason: 'not_live_mode' };
  const projectMeta = data?.metadata?.shipsite_project_id;
  if (!projectMeta || projectMeta !== env.SHIPSITE_PROJECT_ID) {
    return { status: 'ignored', reason: 'project_mismatch' };
  }

  if (ALLOWED_INTENTS.has(type)) {
    const orderKey = data?.metadata?.shipsite_order_id;
    const order = orderKey && await env.DB.prepare('SELECT * FROM orders WHERE id=?').bind(orderKey).first();
    if (!order) return { status: 'ignored', reason: 'order_not_found' };
    if (!moneyMatch(order, data.amount_received ?? data.amount, data.currency)) {
      return { status: 'ignored', reason: 'amount_mismatch' };
    }
    const buyer = data.receipt_email || data.customer_details?.email || order.customer_id;
    if (!buyer) return { status: 'ignored', reason: 'purchaser_missing' };
    const plan = data.metadata?.shipsite_tier_id;
    if (!plan || plan !== order.tier) return { status: 'ignored', reason: 'plan_mismatch' };
    return fulfillOrder(env, orderKey, event.id, 'payment_intent.succeeded', buyer);
  }

  if (ALLOWED_INVOICES.has(type)) {
    const orderKey = data?.metadata?.shipsite_order_id;
    const order = orderKey && await env.DB.prepare('SELECT * FROM orders WHERE id=?').bind(orderKey).first();
    if (!order) return { status: 'ignored', reason: 'order_not_found' };
    // Renewal: the invoice's own amount and period are what renew.
    if (!moneyMatch(order, data.amount_paid, data.currency)) {
      return { status: 'ignored', reason: 'amount_mismatch' };
    }
    const buyer = data.customer_email || data.customer_details?.email || data.customer;
    if (!buyer) return { status: 'ignored', reason: 'purchaser_missing' };
    const plan = data.metadata?.shipsite_tier_id || order.tier;
    if (plan !== order.tier) return { status: 'ignored', reason: 'plan_mismatch' };
    return fulfillOrder(env, orderKey, event.id, 'invoice.paid', buyer);
  }

  if (ALLOWED_REFUNDS.has(type)) {
    const orderKey = data?.metadata?.shipsite_order_id
      || (data.charges?.data?.[0]?.metadata?.shipsite_order_id);
    if (!orderKey) return { status: 'ignored', reason: 'order_not_found' };
    return refundOrder(env, orderKey, event.id, data.id, data.amount_refunded);
  }

  return { status: 'acknowledged', reason: 'unrelated_notification' };
}

// ---------- POST /api/pay/webhook (signed Stripe events) ----------

export async function webhook(request, env) {
  const secret = env.PAYMENT_WEBHOOK_SECRET;
  if (!secret) return fail(503, 'webhook_secret_missing');
  const rawBody = await request.text();
  if (!(await verifyStripeSignature(rawBody, request.headers.get('stripe-signature'), secret))) {
    return fail(400, 'signature_invalid');
  }
  let event;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return fail(400, 'payload_invalid');
  }
  const result = await handleBusinessEvent(env, event);
  return json({ received: true, ...result });
}

// ---------- POST /api/pay/relay ----------

// The relay is a second signed carrier for the same business events. It
// never mutates anything for a probe, and a wrong project or host is 403.
const RELAY_PROJECT = 'prj_4f5313d1-014';
const RELAY_HOST = 'ai-room-redesign.com';

export async function relay(request, env) {
  if (request.method !== 'POST') return fail(405, 'method_not_allowed');
  const secret = env.OWNER_RELAY_SECRET;
  if (!secret) return fail(503, 'relay_secret_missing');   // fail closed
  const rawBody = await request.text();
  const signature = request.headers.get('stripe-signature');
  if (!(await verifyStripeSignature(rawBody, signature, secret))) return fail(403, 'signature_invalid');
  let event;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return fail(403, 'payload_invalid');
  }

  if (event?.type === 'shipsite.relay.probe') {
    const project = event?.data?.object?.project ?? event?.data?.object?.project_id;
    const host = event?.data?.object?.host;
    const ok = project === RELAY_PROJECT && host === RELAY_HOST;
    if (!ok) return fail(403, 'probe_mismatch');
    return new Response(null, {
      status: 204,
      headers: { 'X-Shipsite-Relay-Host': RELAY_HOST, 'Cache-Control': 'no-store' },
    });
  }

  const result = await handleBusinessEvent(env, event);
  return json({ received: true, ...result });
}
