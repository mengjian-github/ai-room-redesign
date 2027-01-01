import { visitor } from './visitor.mjs';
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

// ---------- auth (session row written by the platform's auth module) ----------

const SESSION_COOKIE = "shipsite_session";

function readCookie(request, name) {
  const header = request.headers.get("cookie") || "";
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * GET /api/auth/me — the session row the platform's auth module writes:
 * token_hash is the SHA-256 hex of the shipsite_session cookie token, and the
 * row carries no name or picture, so those come from the hint cookie's payload.
 */
async function handleAuthMe(request, env) {
  if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
  const token = readCookie(request, SESSION_COOKIE);
  const { DB } = env;
  let row = null;
  if (token && DB) {
    try {
      const hash = await sha256Hex(token);
      const nowIso = new Date().toISOString();
      row = await DB.prepare(
        "SELECT * FROM shipsite_sessions WHERE token_hash = ? AND expires_at > ? LIMIT 1"
      )
        .bind(hash, nowIso)
        .first();
    } catch (err) {
      console.error("auth_me_error", err?.message);
      return json({ error: "storage_unavailable" }, 503);
    }
  }
  if (!row) return json({ signedIn: false }, 401);

  // The hint cookie (a base64url payload) carries name and picture; it is
  // optional and never a credential.
  let name = "";
  let picture = "";
  const hint = readCookie(request, "shipsite_session_hint");
  if (hint) {
    try {
      const pad = "=".repeat((4 - (hint.length % 4)) % 4);
      const payload = JSON.parse(Buffer.from(hint.replace(/-/g, "+").replace(/_/g, "/") + pad, "base64").toString("utf8"));
      if (payload && typeof payload === "object") {
        name = typeof payload.name === "string" ? payload.name : "";
        picture = typeof payload.picture === "string" ? payload.picture : "";
      }
    } catch {
      // a malformed hint never breaks sign-in state
    }
  }

  const plan = typeof row.plan_id === "string" && row.plan_id ? row.plan_id : "free";
  let subscription = false;
  if (env.DB && row.user_sub) {
    try {
      const sub = await env.DB.prepare(
        "SELECT 1 FROM user_entitlements WHERE project_id = ? AND user_id = ? AND status = 'active' LIMIT 1"
      )
        .bind(env.SHIPSITE_PROJECT_ID || "", row.user_sub)
        .first();
      subscription = Boolean(sub);
    } catch {
      subscription = false;
    }
  }
  const email = typeof row.user_email === "string" ? row.user_email : "";
  return json({
    signedIn: true,
    user: { email, name, picture },
    plan,
    subscription,
  });
}

/**
 * POST/GET /api/auth/logout — revoke the row, clear both cookies, and answer
 * 303 to / for a browser navigation, JSON for a fetch.
 */
async function handleAuthLogout(request, env) {
  if (request.method !== "POST" && request.method !== "GET") {
    return json({ error: "method_not_allowed" }, 405);
  }
  const token = readCookie(request, SESSION_COOKIE);
  const { DB } = env;
  if (token && DB) {
    try {
      const hash = await sha256Hex(token);
      await DB.prepare("DELETE FROM shipsite_sessions WHERE token_hash = ?").bind(hash).run();
    } catch (err) {
      console.error("auth_logout_error", err?.message);
    }
  }
  const accept = request.headers.get("accept") || "";
  const isFetch = /application\/json/.test(accept) || request.headers.get("x-requested-with") === "XMLHttpRequest";
  const cleared = [
    `${SESSION_COOKIE}=; Path=/; Max-Age=0; Secure; SameSite=Lax`,
    `shipsite_session_hint=; Path=/; Max-Age=0; Secure; SameSite=Lax`,
  ];
  if (isFetch) return json({ signedIn: false }, 200, { "Set-Cookie": cleared });
  return new Response(null, { status: 303, headers: { Location: "/", "Set-Cookie": cleared } });
}

// ---------- pay (checkout, plan, status; relay/webhook fulfillment) ----------

import { handleWebhook, handleCheckout, handleReturn, handlePortal, handlePlan, handlePayStatus } from "./pay.mjs";

// The pricing page's buy links are plain <a href="/api/pay/checkout?plan=...">
// (so the plan is in the page's HTML with no script). A crawler, prefetch or
// prerender following that link must never open a provider session: only a
// visitor's own GET becomes a checkout, and the answer is a 303 redirect to
// the provider's hosted page (the order is persisted by handleCheckout before
// the redirect). Non-browser clients that ask for JSON get the same JSON.
async function handleCheckoutGet(request, env) {
  const ua = (request.headers.get("user-agent") || "").toLowerCase();
  if (/bot\b|crawler|spider|slurp|bingpreview|facebookexternalhit|yandex|baiduspider|duckduckbot/.test(ua)) {
    return json({ error: "forbidden" }, 403);
  }
  const purpose = (
    request.headers.get("purpose") ||
    request.headers.get("sec-purpose") ||
    request.headers.get("x-purpose") ||
    ""
  ).toLowerCase();
  if (purpose.includes("prefetch") || purpose.includes("prerender")) {
    return json({ error: "forbidden" }, 403);
  }
  const query = new URL(request.url).searchParams;
  const plan = query.get("plan") || "";
  const body = { plan };
  const period = query.get("period");
  const intro = query.get("intro");
  if (period) body.period = period;
  if (intro !== null) body.intro = intro;
  const headers = new Headers({ "content-type": "application/json" });
  const cookie = request.headers.get("cookie");
  if (cookie) headers.set("cookie", cookie);
  const forwarded = new Request(request.url, { method: "POST", headers, body: JSON.stringify(body) });
  const res = await handleCheckout(forwarded, env);
  if (res.status !== 200) {
    if (isBrowserNav(request)) return redirect302("/payment-unavailable/");
    return res;
  }
  let data;
  try {
    data = await res.json();
  } catch {
    if (isBrowserNav(request)) return redirect302("/payment-unavailable/");
    return json({ error: "provider_error" }, 502);
  }
  if (!data || typeof data.url !== "string" || !/^https:\/\//.test(data.url)) {
    if (isBrowserNav(request)) return redirect302("/payment-unavailable/");
    return json({ error: "provider_error" }, 502);
  }
  const out = new Headers({ location: data.url, "cache-control": "no-store" });
  const setCookie = res.headers.get("set-cookie");
  if (setCookie) out.append("set-cookie", setCookie);
  return new Response(null, { status: 303, headers: out });
}

// A browser navigation (a visitor clicking a buy link) gets a plain site page
// on provider failure; the page's own fetch calls keep the JSON answer.
function isBrowserNav(request) {
  const accept = request.headers.get("accept") || "";
  const mode = request.headers.get("sec-fetch-mode") || "";
  return accept.includes("text/html") && mode === "navigate";
}

function redirect302(location) {
  return new Response(null, { status: 302, headers: { location, "cache-control": "no-store" } });
}

// ---------- router ----------

export async function handleApi(request, env, ctx) {
  const { pathname } = new URL(request.url);
  if (pathname === "/api/auth/me" && request.method === "GET") return handleAuthMe(request, env);
  if (pathname === "/api/auth/logout" && (request.method === "POST" || request.method === "GET"))
    return handleAuthLogout(request, env);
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
    // /api/pay/relay is mounted in worker.mjs by the platform's relay before
    // handleApi runs; the site's own webhook verifies STRIPE_WEBHOOK_SECRET and
    // then shares fulfillment with the relay through fulfillStripeEvent.
    if (pathname === "/api/pay/webhook" && request.method === "POST") return withCors(await handleWebhook(request, env), cors);
    if (pathname === "/api/pay/checkout" && request.method === "GET") return handleCheckoutGet(request, env);
    if (pathname === "/api/pay/checkout" && request.method === "POST") return withCors(await handleCheckout(request, env), cors);
    if (pathname === "/api/pay/return" && request.method === "GET") return handleReturn(request, env);
    if (pathname === "/api/pay/plan" && (request.method === "GET" || request.method === "POST"))
      return withCors(await handlePlan(request, env), cors);
    if (pathname === "/api/pay/portal" && (request.method === "GET" || request.method === "POST")) {
      const res = await handlePortal(request, env);
      // A plain browser navigation to /api/pay/portal (the manage/cancel link)
      // follows the portal URL instead of showing JSON.
      if (request.method === "GET" && request.headers.get("sec-fetch-mode") === "navigate" && res.status === 200) {
        try {
          const data = await res.json();
          if (data && typeof data.url === "string" && /^https:\/\//.test(data.url)) {
            return new Response(null, { status: 303, headers: { location: data.url, "cache-control": "no-store" } });
          }
        } catch {
          /* fall through to the JSON answer */
        }
      }
      return withCors(res, cors);
    }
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
