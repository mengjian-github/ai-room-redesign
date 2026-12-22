// Room Redesign AI — POST /api/pay/relay: the site's signed payment relay.
//
// A relay worker forwards provider events here over a private channel. It is
// the second, signed path into the same fulfillment code the direct callback
// uses, so a buyer is granted exactly once whichever path carries the event.
//
// Security contract:
//   * Fail closed: without OWNER_RELAY_SECRET nothing is accepted (403).
//   * Only a fresh timestamp + HMAC-SHA256 signature over the exact raw body
//     (`t.<unix>.<raw body>`, t and v1 in the signature header) is accepted,
//     compared in constant time, within TIMESTAMP_MAX_SKEW seconds.
//   * A probe ({kind:"probe", project, host}) answers 204 with
//     X-Shipsite-Relay-Host on an exact project+host match, 403 on either
//     mismatch, and never touches business data.
//   * An event must be live mode and this project's, then it goes through the
//     shared verifier in backend/fulfill.mjs: durable order, purchaser, plan,
//     currency and amount all re-checked server-side before any grant.
//   * Redirects never grant: nothing here reads a success URL.

import {
  PROJECT, HOST,
  fulfillInvoicePaid, fulfillRefund, fulfillCancelled, markCheckoutPaid,
} from "./fulfill.mjs";

const MAX_BODY_BYTES = 1024 * 1024;
const TIMESTAMP_MAX_SKEW = 300; // seconds
const HEX64 = /^[0-9a-f]{64}$/i;

function json(body, status, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
}

// Constant-time hex compare of equal-length digests.
function timingSafeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function parseSignatureHeader(header) {
  const out = {};
  for (const kv of String(header ?? "").split(",")) {
    const i = kv.indexOf("=");
    if (i === -1) continue;
    out[kv.slice(0, i).trim()] = kv.slice(i + 1).trim();
  }
  return out;
}

async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Verifies the relay signature over the exact raw body. Fresh only.
async function verifySignature(request, rawBody, env) {
  const secret = typeof env.OWNER_RELAY_SECRET === "string" ? env.OWNER_RELAY_SECRET : "";
  if (!secret) return { ok: false, error: "relay_unavailable" };

  const tsRaw = request.headers.get("shipsite-relay-timestamp") ?? "";
  const sigHeader = request.headers.get("shipsite-relay-signature") ?? "";
  const ts = Number(tsRaw);
  if (!Number.isInteger(ts) || ts <= 0) return { ok: false, error: "bad_timestamp" };
  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - ts) > TIMESTAMP_MAX_SKEW) return { ok: false, error: "stale_timestamp" };

  const parts = parseSignatureHeader(sigHeader);
  const v1 = String(parts.v1 ?? "").toLowerCase();
  if (!HEX64.test(v1)) return { ok: false, error: "bad_signature" };

  const expected = await hmacHex(secret, `${ts}.${rawBody}`);
  if (!timingSafeEqualHex(expected, v1)) return { ok: false, error: "bad_signature" };
  return { ok: true };
}

// A probe is a reachability handshake: it proves the relay channel and this
// host/project pairing. It answers 204 on an exact match, 403 on either
// mismatch, and never reads or writes business data.
function handleProbe(payload) {
  const project = payload?.project;
  const host = payload?.host;
  const headers = { "X-Shipsite-Relay-Host": HOST };
  if (project === PROJECT && host === HOST) {
    return new Response(null, { status: 204, headers: { ...headers, "Cache-Control": "no-store" } });
  }
  return json({ error: "probe_mismatch" }, 403, headers);
}

async function handleEvent(payload) {
  // Only live-mode events for this project are ever fulfilled; anything else
  // is refused before it can touch an order.
  if (payload?.mode !== "live") return json({ error: "mode_not_live" }, 403);
  if (payload?.project !== PROJECT) return json({ error: "project_mismatch" }, 403);

  const type = String(payload?.type ?? "");
  const ev = payload?.object ?? {};
  switch (type) {
    case "invoice.paid":
    case "invoice.payment_succeeded": {
      const { status, body } = await fulfillInvoicePaid(ev, { source: "relay" });
      return json(body, status);
    }
    case "charge.refunded": {
      const { status, body } = await fulfillRefund(ev, { source: "relay" });
      return json(body, status);
    }
    case "customer.subscription.deleted":
    case "customer.subscription.canceled": {
      const { status, body } = await fulfillCancelled(ev, { source: "relay" });
      return json(body, status);
    }
    case "checkout.session.completed": {
      // Never grants from a redirect: the session must be a server-side
      // retrieved, paid session that maps to a durable order; otherwise it
      // stays pending and the signed invoice event does the granting.
      const { status, body } = await markCheckoutPaid(ev, { source: "relay" });
      return json(body, status);
    }
    default:
      // Acknowledged with no side effects: unrelated notifications are not errors.
      return json({ ok: true, ignored: true }, 202);
  }
}

export async function handleRelay(request, env, _ctx) {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  // Fail closed before anything else: no secret, no relay.
  const secret = typeof env.OWNER_RELAY_SECRET === "string" ? env.OWNER_RELAY_SECRET : "";
  if (!secret) return json({ error: "relay_unavailable" }, 403);

  const size = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(size) && size > MAX_BODY_BYTES) return json({ error: "body_too_large" }, 413);

  const rawBuffer = await request.arrayBuffer();
  if (rawBuffer.byteLength > MAX_BODY_BYTES) return json({ error: "body_too_large" }, 413);
  const rawBody = new TextDecoder().decode(rawBuffer); // exact bytes the signature covers

  const check = await verifySignature(request, rawBody, env);
  if (!check.ok) return json({ error: check.error }, 403);

  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return json({ error: "bad_payload" }, 400);
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return json({ error: "bad_payload" }, 400);
  }

  const kind = String(payload.kind ?? "");
  if (kind === "probe") return handleProbe(payload);
  if (kind === "event") return handleEvent(payload);
  return json({ error: "unknown_kind" }, 400);
}
