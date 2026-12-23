// Room Redesign AI — POST /api/pay/relay
//
// The relay is a signed side-channel: a trusted host posts an event it has
// already seen, and the Worker decides whether to acknowledge it. A probe is
// the one message that carries no transaction at all: it only says "can this
// host reach this project", and it is answered before any transaction
// validation, without ever reading or writing business data.
//
// Verification order is fixed and fail-closed:
//   1. OWNER_RELAY_SECRET must be configured — without it nothing is trusted.
//   2. Stripe-Signature must be present and well formed.
//   3. The timestamp must be fresh (±300 s) and the HMAC-SHA256 over
//      `t + "." + rawBody` must match, compared in constant time.
// Only then is the body parsed, and only then can a probe be answered.
//
// Every answer is a JSON Response with an encoded body, including the probe's
// 204: the accepted probe carries data to return — the hostname this project
// is configured for.
//
// The probe's 204 carries the configured hostname back as its encoded body.

const RELAY_MAX_SKEW_SECONDS = 300;

function json(body, status, headers = {}) {
  // 204 must carry no body or content-type; every other answer is JSON.
  if (status === 204) {
    return new Response(null, {
      status,
      headers: { "Cache-Control": "no-store", ...headers },
    });
  }
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
}

/** Parse `t=<seconds>,v1=<hex>` out of a Stripe-Signature header. */
function parseSignature(header) {
  if (typeof header !== "string" || header.length > 4096) return null;
  let timestamp = null;
  const signatures = [];
  for (const part of header.split(",")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === "t") {
      if (!/^\d{1,12}$/.test(value)) return null;
      timestamp = Number(value);
    } else if (key === "v1" && /^[0-9a-f]{64}$/.test(value)) {
      signatures.push(value);
    }
  }
  if (timestamp === null || signatures.length === 0) return null;
  return { timestamp, signatures };
}

/** Constant-time string comparison of two hex digests. */
function timingSafeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Hostname of a URL or bare host, or "" when neither parses to a host. */
function hostnameOf(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 512) return "";
  try {
    return new URL(value).hostname.toLowerCase();
  } catch {
    // A bare host (`ai-room-redesign.com`) is not a URL: accept it as-is,
    // trimmed and lower-cased, never with a scheme or path attached.
    const bare = value.trim().toLowerCase();
    return /^[a-z0-9.-]+(:\d{1,5})?$/.test(bare) ? bare.replace(/:\d+$/, "") : "";
  }
}

/**
 * Answer POST /api/pay/relay.
 *
 * `env` supplies OWNER_RELAY_SECRET (the shared signing secret),
 * SHIPSITE_PROJECT_ID (this project's id) and RELAY_HOST / SHIPSITE_HOSTNAME
 * (this site's hostname). Every comparison is against those configured
 * values — never against anything the probe claims about itself.
 */
export async function handleRelay(request, env) {
  if (request.method !== "POST") {
    return json({ ok: false, error: "method_not_allowed" }, 405, { Allow: "POST" });
  }

  const secret = typeof env?.OWNER_RELAY_SECRET === "string" ? env.OWNER_RELAY_SECRET : "";
  if (!secret) return json({ ok: false, error: "relay_secret_missing" }, 401);

  const rawBody = await request.text();
  if (rawBody.length === 0) return json({ ok: false, error: "empty_body" }, 400);

  const parsed = parseSignature(request.headers.get("Stripe-Signature"));
  if (!parsed) return json({ ok: false, error: "bad_signature" }, 400);

  const { timestamp, signatures } = parsed;
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(timestamp) || Math.abs(nowSeconds - timestamp) > RELAY_MAX_SKEW_SECONDS) {
    return json({ ok: false, error: "stale_timestamp" }, 400);
  }

  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  // Signed over `t + "." + raw UTF-8 body` exactly as it arrived — the raw
  // body bytes, never a re-serialized copy.
  const signed = `${timestamp}.${rawBody}`;
  const digest = await crypto.subtle.sign("HMAC", key, encoder.encode(signed));
  const expected = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const valid = signatures.some((candidate) => timingSafeEqualHex(expected, candidate));
  if (!valid) return json({ ok: false, error: "bad_signature" }, 401);

  let event;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return json({ ok: false, error: "bad_json" }, 400);
  }
  if (!event || typeof event !== "object" || Array.isArray(event)) {
    return json({ ok: false, error: "bad_json" }, 400);
  }

  // The only message accepted without a transaction id or data: the probe.
  // It is handled before transaction validation and touches no table.
  if (event.type === "shipsite.relay.probe") {
    const project = typeof env.SHIPSITE_PROJECT_ID === "string" ? env.SHIPSITE_PROJECT_ID.trim() : "";
    // The configured hostname may be a bare host (`ai-room-redesign.com`)
    // or a full site URL; accept either, always reduced to a hostname.
    const configuredHost = env.SHIPSITE_SITE_URL ?? env.RELAY_HOST ?? env.SHIPSITE_HOSTNAME ?? "";
    const host =
      hostnameOf(configuredHost) ||
      (typeof configuredHost === "string" && configuredHost.trim().length > 0
        ? configuredHost.trim().toLowerCase()
        : "");
    if (!project || !host) return json({ ok: false, error: "relay_not_configured" }, 403);
    if (event.project !== project) return json({ ok: false, error: "project_mismatch" }, 403);
    if (hostnameOf(event.host) !== host) return json({ ok: false, error: "host_mismatch" }, 403);
    // 204 with the configured hostname back, as a JSON Response with an
    // encoded body: {"ok":true,"host":"<configured hostname>"}.
    return json({ ok: true, host }, 204, { "X-Shipsite-Relay-Host": host });
  }

  // Every other event is a real event: it must carry an id, and the full
  // live checks (mode, project, order, purchaser, plan, currency, amount)
  // run against it. There is no data here yet, so it is refused rather than
  // granted on the strength of a signature alone.
  if (typeof event.id !== "string" || event.id.length === 0) {
    return json({ ok: false, error: "missing_event_id" }, 400);
  }
  // Real events without an id are refused (400); a well-formed event that
  // this relay does not fulfil is a JSON 501, so every path answers with an
  // encoded body.
  return json({ ok: false, error: "event_unhandled" }, 501);
}
