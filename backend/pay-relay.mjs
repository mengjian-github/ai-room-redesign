// POST /api/pay/relay — the platform's signed event relay.
//
// The request is verified exactly like a Stripe webhook, except the signing
// secret is OWNER_RELAY_SECRET: OWNER_RELAY_SECRET is a Worker secret (never a
// wrangler var), the Stripe-Signature header must carry a fresh timestamp and
// the v1 signature must equal a constant-time HMAC-SHA256 over
// "<timestamp>.<raw UTF-8 body>". Without the secret the route fails closed —
// nothing is accepted, nothing is read from the body, no data is touched.
//
// Two kinds of request reach this route:
//   1. The probe `shipsite.relay.probe`. It carries no transaction id and no
//      data, it is checked before any transaction validation, and it answers
//      204 with X-Shipsite-Relay-Host when its project and host match this
//      site's configured project id and hostname; either mismatch answers 403.
//      It never reads or writes business data.
//   2. A real provider event. It is refused here without an event id and is
//      otherwise handed to the site's own webhook path, which keeps every live
//      event and entitlement check: live mode, project stamp, durable order,
//      purchaser, plan, currency and amount, idempotent fulfillment.
//
// The configured project comes from SHIPSITE_PROJECT_ID and the configured
// hostname from NEXT_PUBLIC_SITE_URL — never from the probe's own values.

import { createHmac, timingSafeEqual } from "node:crypto";
import { handleWebhook } from "./pay.mjs";

const PROBE_TYPE = "shipsite.relay.probe";

/** The configured hostname (no scheme): NEXT_PUBLIC_SITE_URL, else this site's host. */
export function relayHostname(env) {
  const explicit = String(env.SHIPSITE_RELAY_HOST || "").trim().toLowerCase();
  if (explicit) return explicit;
  const site = String(env.NEXT_PUBLIC_SITE_URL || env.SHIPSITE_SITE_URL || "").trim();
  const host = String(site || "")
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
    .replace(/\/.*$/, "")
    .split("@")
    .pop()
    .split(":")[0]
    .toLowerCase();
  return host || "";
}

/** Constant-time string compare: equal length and equal bytes. */
function safeEqual(a, b) {
  const left = Buffer.from(String(a), "utf8");
  const right = Buffer.from(String(b), "utf8");
  if (left.length === 0 || left.length !== right.length) return false;
  try {
    return timingSafeEqual(left, right);
  } catch {
    return false;
  }
}

/** Fresh timestamp inside the 5-minute window, exactly as Stripe's own verification. */
function freshTimestamp(value) {
  const ts = Number(value);
  if (!Number.isFinite(ts) || String(ts).split(".")[0] !== String(value).trim()) return false;
  const now = Math.floor(Date.now() / 1000);
  return Math.abs(now - ts) <= 300;
}

/**
 * Verify Stripe-Signature over the raw body with OWNER_RELAY_SECRET.
 * Returns { ok: true } or { ok: false, status, error }. Fails closed: with no
 * secret configured every request is refused before its body is parsed.
 */
export function verifyRelaySignature(secret, header, rawBody) {
  if (!secret || typeof secret !== "string" || secret.length === 0) {
    return { ok: false, status: 503, error: "relay_secret_missing" };
  }
  const raw = typeof rawBody === "string" ? rawBody : null;
  if (raw === null) return { ok: false, status: 400, error: "missing_body" };

  const parts = String(header || "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  let timestamp = "";
  const signatures = [];
  for (const part of parts) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === "t") timestamp = value;
    else if (key === "v1" && value) signatures.push(value.toLowerCase());
  }
  if (!timestamp || signatures.length === 0) {
    return { ok: false, status: 400, error: "bad_signature_header" };
  }
  // Freshness first: an old timestamp never reaches the HMAC.
  if (!freshTimestamp(timestamp)) return { ok: false, status: 400, error: "timestamp_out_of_range" };

  const expected = createHmacSha256Hex(secret, `${timestamp}.${raw}`);
  let matched = false;
  for (const candidate of signatures) {
    if (!/^[0-9a-f]{64}$/.test(candidate)) continue;
    if (safeEqual(candidate, expected)) matched = true;
  }
  if (!matched) return { ok: false, status: 400, error: "signature_mismatch" };
  return { ok: true };
}

function createHmacSha256Hex(secret, payload) {
  return createHmac("sha256", secret).update(payload, "utf8").digest("hex");
}

// ---------------------------------------------------------------------------

export async function handleRelay(request, env, deps = {}) {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  // 1. Fail closed before anything else: no secret, no relay.
  const secret = String(env.OWNER_RELAY_SECRET || "");
  if (!secret) return json({ error: "relay_secret_missing" }, 503);

  // 2. Read the raw body as UTF-8 text — the bytes that were signed.
  const rawBody = await request.text();
  if (!rawBody) return json({ error: "missing_body" }, 400);

  // 3. Freshness and signature, constant-time, over the raw body.
  const header = request.headers.get("stripe-signature") || "";
  const verified = verifyRelaySignature(secret, header, rawBody);
  if (!verified.ok) return json({ error: verified.error }, verified.status);

  // 4. Parse only after the signature matched.
  let event = null;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return json({ error: "invalid_payload" }, 400);
  }
  if (!event || typeof event !== "object") return json({ error: "invalid_payload" }, 400);

  // 5. The probe: checked before any transaction validation, never touching
  //    business data. Its own project/host values are compared against the
  //    configured ones — never inferred from the probe.
  if (event.type === PROBE_TYPE) {
    const configuredProject = String(env.SHIPSITE_PROJECT_ID || "").trim();
    const configuredHost = relayHostname(env);
    const probeProject = typeof event.project === "string" ? event.project.trim() : "";
    const probeHost =
      typeof event.host === "string"
        ? event.host.trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/\/.*$/, "")
        : "";
    if (!configuredProject || !configuredHost) return json({ error: "relay_not_configured" }, 403);
    if (!safeEqual(probeProject, configuredProject)) return json({ error: "project_mismatch" }, 403);
    if (!safeEqual(probeHost, configuredHost)) return json({ error: "host_mismatch" }, 403);
    return new Response(null, {
      status: 204,
      headers: {
        "x-shipsite-relay-host": configuredHost,
        "cache-control": "no-store",
      },
    });
  }

  // 6. A real event: refuse it here when it carries no event id, then run it
  //    through the site's own webhook handler so every live check applies.
  const eventId = event.id;
  if (typeof eventId !== "string" || !eventId) return json({ error: "missing_event_id" }, 400);

  return handleWebhook(request, env, { ...deps, rawBody });
}

function json(body, status) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}
