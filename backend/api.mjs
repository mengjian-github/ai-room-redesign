// Room Redesign AI — the site's own Worker API.
// Free-first: visitor auth is production-only; no checkout or paid launch.
//   POST /api/_site/contact  — the contact form's fixed platform path, kept in D1.
//   POST /api/_site/events   — the events kit's single-event endpoint.
//   POST /api/restyle        — the paid cloud restyle entry; 503 api_key_missing
//                              until the owner connects OPENAI_API_KEY.
//   GET  /api/pay/status     — readiness probe (keys not bound on free-first).

const HEX = /^[0-9a-f]{16}$/;
const SAFE_WORD = /^[a-z0-9][a-z0-9_.-]{0,63}$/;

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extraHeaders },
  });
}

function id(prefix) {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return prefix + [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Rate limiting: a preview key limits per visitor (QA's x-shipsite-qa-visit
// header names the visit), never on the address alone.
const hits = new Map();
function rateLimit(bucket, max, windowMs) {
  const now = Date.now();
  for (const [k, entry] of hits) if (entry.reset < now) hits.delete(k);
  const entry = hits.get(bucket);
  if (entry && entry.reset > now && entry.count >= max) return false;
  hits.set(bucket, { count: entry && entry.reset > now ? entry.count + 1 : 1, reset: (entry?.reset ?? now) + windowMs });
  return true;
}

async function readJson(request) {
  try { return await request.json(); } catch { return null; }
}

// ---------- contact ----------

async function handleContact(request, env) {
  const visit = request.headers.get("x-shipsite-qa-visit");
  const bucket = visit ? `qa:${visit}` : `ip:${request.headers.get("cf-connecting-ip") ?? "unknown"}`;
  if (!rateLimit(`contact:${bucket}`, 5, 60_000)) {
    return json({ ok: false, error: "rate_limited", detail: "Too many messages from this visitor; try again later." }, 429);
  }
  const body = await readJson(request);
  if (!body || typeof body !== "object") return json({ ok: false, error: "bad_request" }, 400);
  const email = String(body.email ?? "").trim();
  const message = String(body.message ?? "").trim();
  const name = String(body.name ?? "").trim();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ ok: false, error: "invalid_email" }, 400);
  if (!message || message.length < 2) return json({ ok: false, error: "empty_message" }, 400);
  if (message.length > 20_000 || email.length > 320 || name.length > 200) return json({ ok: false, error: "too_long" }, 413);
  const { DB } = env;
  if (!DB) return json({ ok: false, error: "storage_unavailable" }, 503);
  await DB.prepare("INSERT INTO shipsite_contact_messages (id, path, payload, created_at) VALUES (?, ?, ?, ?)")
    .bind(id("msg_"), String(body.path ?? "/contact/").slice(0, 200),
      JSON.stringify({ name, email, message, ...pickExtra(body) }), new Date().toISOString())
    .run();
  return json({ ok: true });
}

function pickExtra(body) {
  const extra = {};
  for (const [k, v] of Object.entries(body)) {
    if (["email", "message", "name", "path"].includes(k)) continue;
    if (SAFE_WORD.test(k) && typeof v === "string" && v.length <= 500) extra[k] = v;
  }
  return extra;
}

// ---------- events ----------

const EVENT_NAME = /^[a-z][a-z0-9_]{0,63}$/;
// Events that only the Worker may record (payments are gated off in this
// free-first version; a forged funnel event never lands).
const FORBIDDEN_EVENTS = new Set(["checkout_started", "purchase", "refund", "checkout_completed", "checkout_expired"]);

async function handleEvent(request, env) {
  const visit = request.headers.get("x-shipsite-qa-visit");
  const bucket = visit ? `qa:${visit}` : `ip:${request.headers.get("cf-connecting-ip") ?? "unknown"}`;
  if (!rateLimit(`event:${bucket}`, 240, 60_000)) return json({ ok: false, error: "rate_limited" }, 429);
  const body = await readJson(request);
  if (!body || typeof body !== "object") return json({ ok: false, error: "bad_request" }, 400);
  const name = String(body.name ?? "");
  if (!EVENT_NAME.test(name)) return json({ ok: false, error: "invalid_name" }, 400);
  if (FORBIDDEN_EVENTS.has(name)) return json({ ok: false, error: "forbidden_event" }, 403);
  const { DB } = env;
  if (!DB) return json({ ok: false, error: "storage_unavailable" }, 503);
  const props = typeof body.props === "object" && body.props !== null ? body.props : {};
  // First-party prop allowlist: only aggregate, anonymous, non-identifying
  // fields survive. Free text, raw URLs, titles and browser-claimed ids are
  // dropped before the row is written; sid/attempt_id are never retained.
  const ALLOWED_PROPS = new Set([
    "probe", "site_version_id", "entrance", "kit", "export", "export_kind",
    "plan_id", "tier_id", "offer_id", "variant", "moment", "ref", "mode",
    "attempt", "status", "width", "height", "count", "step", "source",
    "reason", "file_type", "locale", "viewport", "action", "tool", "page",
  ]);
  const clean = {};
  for (const [k, v] of Object.entries(props)) {
    if (!ALLOWED_PROPS.has(k) || !SAFE_WORD.test(k)) continue;
    if (k === "sid" || k === "attempt_id") continue;
    if (typeof v === "string" && v.length <= 200 && /^[A-Za-z0-9_.:/-]{1,64}$/.test(v)) clean[k] = v;
    else if (typeof v === "number" && Number.isFinite(v)) clean[k] = v;
    else if (typeof v === "boolean") clean[k] = v;
  }
  // The version is never a browser claim: it comes only from this Worker's
  // own validated env, and is omitted when the deployment has none.
  const version = typeof env.SHIPSITE_EVENT_VERSION === "string" ? env.SHIPSITE_EVENT_VERSION.trim() : "";
  if (/^ver_[a-zA-Z0-9_.-]{1,124}$/.test(version)) clean.site_version_id = version;
  else delete clean.site_version_id;
  if (name === "page_view" && clean.entrance === true) clean.entrance = true;
  else delete clean.entrance;
  // Aggregate mode: the kit's sid and attempt_id are never retained.
  delete clean.sid;
  delete clean.attempt_id;
  await DB.prepare("INSERT INTO shipsite_events (id, name, path, props, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(id("evt_"), name, String(body.path ?? "/").slice(0, 200), JSON.stringify(clean), new Date().toISOString())
    .run();
  return json({ ok: true });
}

// ---------- restyle (paid feature, gated) ----------

async function handleRestyle(request, env) {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const { OPENAI_API_KEY, DB } = env;
  if (!DB) return json({ error: "storage_unavailable" }, 503);
  if (!OPENAI_API_KEY) {
    return json({ error: "api_key_missing", detail: "OPENAI_API_KEY is not set on the Worker; connect the image provider in Studio." }, 503);
  }
  // Free-first: no sessions exist yet, so no caller can hold an entitlement.
  return json({ error: "auth_required" }, 401);
}

// ---------- weekly results count (trust: the real number, never invented) ----------

// Counts the restyle results actually recorded in shipsite_events over the
// past 7 days. A result is a completed tool run (task_complete) or a saved
// export; the paid cloud restyle records restyle_result when it ships.
async function handleResultsWeek(env) {
  const { DB } = env;
  if (!DB) return json({ ok: false, error: "storage_unavailable" }, 503);
  const row = await DB.prepare(
    "SELECT COUNT(*) AS n FROM shipsite_events WHERE name IN ('restyle_result', 'result', 'task_complete', 'export') AND created_at >= datetime('now', '-7 days')"
  ).first();
  return json({ ok: true, results: Number(row?.n ?? 0), window_days: 7 });
}

// ---------- pay (relay, checkout, plan, session, status) ----------

import { handleWebhook, handleCheckout, handlePlan, handlePayStatus } from "./pay.mjs";
// The relay handler reads the raw body for signature verification, so it lives
// in its own module and is routed directly (never through readJson).
import { handleRelay } from "./pay-relay.mjs";
import { visitor } from './visitor.mjs';

// ---------- router ----------

export async function handleApi(request, env, ctx) {
  const { pathname } = new URL(request.url);
  if (pathname.startsWith('/api/auth/')) return visitor(request, env);
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Shipsite-QA-Visit",
  };
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  try {
    if (pathname === "/api/_site/contact" && request.method === "POST") return withCors(await handleContact(request, env), cors);
    if (pathname === "/api/_site/events" && request.method === "POST") return withCors(await handleEvent(request, env), cors);
    if (pathname === "/api/restyle") return withCors(await handleRestyle(request, env), cors);
    if (pathname === "/api/results/week" && request.method === "GET") return withCors(await handleResultsWeek(env), cors);
    if (pathname === "/api/pay/status" && request.method === "GET") return withCors(handlePayStatus(env), cors);
    if (pathname === "/api/pay/relay" && request.method === "POST") return withCors(await handleRelay(request, env), cors);
    if (pathname === "/api/pay/webhook" && request.method === "POST") return withCors(await handleWebhook(request, env), cors);
    if (pathname === "/api/pay/checkout" && request.method === "POST") return withCors(await handleCheckout(request, env), cors);
    if (pathname === "/api/pay/plan" && request.method === "POST") return withCors(await handlePlan(request, env), cors);
    if (pathname === "/api/pay/return" && request.method === "GET") return withCors(await handleReturn(request, env), cors);
    if (pathname === "/api/pay/portal" && request.method === "POST") return withCors(await handlePortal(request, env), cors);
    return json({ error: "not_found" }, 404, cors);
  } catch (err) {
    console.error("api_error", pathname, err?.message);
    return json({ error: "internal_error" }, 500, cors);
  }
}

function withCors(response, cors) {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(cors)) headers.set(k, v);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
