// The site's own Google sign-in (owner requirement, 2026-12-16: visitor Google
// login on every edition including the free one; anonymous free use stays
// fully local and costs nothing — no paid request touches these routes).
//
//   GET  /api/auth/config            → { sign_in_ready, reason? }
//   GET  /api/auth/me                → session or 401
//   GET  /api/auth/google/start      → 303 to accounts.google.com (state+nonce)
//   GET  /api/auth/google/callback   → verifies the Google identity, opens a session
//   POST /api/auth/logout            → ends the session, clears both cookies
//
// Credentials come only from the Worker's own GOOGLE_CLIENT_ID /
// GOOGLE_CLIENT_SECRET — never a broker, never another site's pair, never a
// placeholder. Unconfigured, every route answers honestly (config false, the
// start redirects the browser back with ?signin=unavailable); no 503.
// Sessions live in this site's D1 (users / sessions tables from 0001_init.sql,
// OAuth states in oauth_states from 0002_auth.sql); existing user ids and
// sessions are preserved — a returning Google identity keeps its user row.

const STATE_TTL_MS = 10 * 60 * 1000;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SESSION_COOKIE = "shipsite_session";
const HINT_COOKIE = "shipsite_session_hint";
const AUTH_ISSUERS = ["https://accounts.google.com", "https://oauth2.googleapis.com"];

function b64url(bytes) {
  let s = btoa(String.fromCharCode(...new Uint8Array(bytes)));
  return s.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return b64url(bytes);
}

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
}

function cookiesOf(request) {
  const out = {};
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0) out[part.slice(0, at).trim()] = part.slice(at + 1).trim();
  }
  return out;
}

function sessionCookie(token, maxAgeSeconds) {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
}

function hintCookie(maxAgeSeconds) {
  return `${HINT_COOKIE}=1; Path=/; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
}

/** True only when the redirect stays on this site: the callback must never open a session on another origin. */
function sameOriginReturn(origin, candidate) {
  try {
    const url = new URL(candidate, origin);
    return (url.origin === origin) && url.pathname.startsWith("/") && !url.pathname.startsWith("//");
  } catch { return false; }
}

function configured(env) {
  return Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
}

function originOf(request) {
  return new URL(request.url).origin;
}

// ---------- routes ----------

export async function handleAuthConfig(request, env) {
  return json(configured(env) ? { sign_in_ready: true } : { sign_in_ready: false, reason: "google_sign_in_not_configured" });
}

export async function handleAuthMe(request, env) {
  const { DB } = env;
  if (!DB) return json({ signedIn: false }, 401);
  const token = cookiesOf(request)[SESSION_COOKIE];
  if (!token) return json({ signedIn: false }, 401);
  const row = await DB.prepare(
    "SELECT u.id, u.email, u.name, u.picture FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > ? LIMIT 1"
  ).bind(token, Date.now()).first();
  if (!row) return json({ signedIn: false }, 401);
  return json({ signedIn: true, user: { email: row.email, name: row.name ?? null, picture: row.picture ?? null }, plan: "free", subscription: false });
}

export async function handleGoogleStart(request, env) {
  const origin = originOf(request);
  const url = new URL(request.url);
  const returnTo = sameOriginReturn(origin, url.searchParams.get("returnTo") ?? "/") ? (url.searchParams.get("returnTo") ?? "/") : "/";
  if (!configured(env) || !env.DB) {
    // Honest browser fallback: nothing is invented, the visitor is told sign-in is not connected yet.
    const back = new URL(returnTo, origin);
    back.searchParams.set("signin", "unavailable");
    return Response.redirect(back.href, 303);
  }
  const state = randomToken();
  const nonce = randomToken();
  await env.DB.prepare("INSERT INTO oauth_states (state, nonce, return_to, created_at) VALUES (?, ?, ?, ?)")
    .bind(state, nonce, returnTo, Date.now()).run();
  await env.DB.prepare("DELETE FROM oauth_states WHERE created_at < ?").bind(Date.now() - STATE_TTL_MS).run();
  const redirectUri = `${origin}/api/auth/google/callback`;
  const authorize = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authorize.searchParams.set("client_id", env.GOOGLE_CLIENT_ID);
  authorize.searchParams.set("redirect_uri", redirectUri);
  authorize.searchParams.set("response_type", "code");
  authorize.searchParams.set("scope", "openid email profile");
  authorize.searchParams.set("state", state);
  authorize.searchParams.set("nonce", nonce);
  authorize.searchParams.set("prompt", "select_account");
  return Response.redirect(authorize.href, 303);
}

async function verifyIdToken(env, idToken, expectedNonce) {
  const parts = String(idToken).split(".");
  if (parts.length !== 3) throw new Error("bad_token_shape");
  const head = JSON.parse(atob(parts[0].replace(/-/g, "+").replace(/_/g, "/")));
  const claims = JSON.parse(atob(parts[1].replace(/-/g, "+").replace(/_/g, "/")));
  if (head.alg !== "RS256") throw new Error("bad_alg");
  if (!AUTH_ISSUERS.includes(claims.iss)) throw new Error("bad_issuer");
  if (claims.aud !== env.GOOGLE_CLIENT_ID) throw new Error("bad_audience");
  if (typeof claims.exp !== "number" || claims.exp * 1000 < Date.now() - 60_000) throw new Error("expired");
  if (expectedNonce && claims.nonce !== expectedNonce) throw new Error("bad_nonce");
  return claims;
}

// Cross-checks the id_token received directly from Google's token endpoint
// (authorization-code exchange with the client secret, over TLS) against
// Google's userinfo endpoint: the sub must match and the email must be verified.
export async function verifyGoogleIdentity(env, accessToken, claims) {
  if (!accessToken) throw new Error("no_access_token");
  const response = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { Authorization: `Bearer ${accessToken}` },
    cache: "no-store",
  });
  if (!response.ok) throw new Error("userinfo_unavailable");
  const info = await response.json();
  if (typeof info.sub !== "string" || info.sub !== claims.sub) throw new Error("sub_mismatch");
  if (info.email_verified !== true && info.email_verified !== undefined) throw new Error("email_unverified");
  return { claims, info };
}

export async function handleGoogleCallback(request, env) {
  const origin = originOf(request);
  const url = new URL(request.url);
  const fail = (reason) => {
    const back = new URL("/", origin);
    back.searchParams.set("signin", reason);
    return Response.redirect(back.href, 303);
  };
  if (!configured(env) || !env.DB) return fail("unavailable");
  const error = url.searchParams.get("error");
  if (error) return fail("cancelled");
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state) return fail("bad_response");
  const row = await env.DB.prepare("SELECT nonce, return_to, created_at FROM oauth_states WHERE state = ? LIMIT 1").bind(state).first();
  await env.DB.prepare("DELETE FROM oauth_states WHERE state = ?").bind(state).run();
  if (!row || Date.now() - Number(row.created_at) > STATE_TTL_MS) return fail("expired_state"); // wrong or replayed state is rejected
  const returnTo = sameOriginReturn(origin, row.return_to) ? row.return_to : "/";
  let tokenBody;
  try {
    const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: `${origin}/api/auth/google/callback`,
        grant_type: "authorization_code",
      }),
    });
    if (!tokenResponse.ok) return fail("token_exchange_failed");
    tokenBody = await tokenResponse.json();
  } catch { return fail("token_exchange_failed"); }
  let claims;
  try { claims = await verifyIdToken(env, tokenBody.id_token, row.nonce); }
  catch { return fail("unverified_identity"); }
  if (!claims.sub || !claims.email) return fail("unverified_identity");
  // Cross-check the identity against Google's userinfo endpoint before trusting it.
  try { await verifyGoogleIdentity(env, tokenBody.access_token, claims); }
  catch { return fail("unverified_identity"); }

  // Preserve existing user ids: a returning Google identity keeps its row and session history.
  const existing = await env.DB.prepare("SELECT id FROM users WHERE google_sub = ? LIMIT 1").bind(claims.sub).first();
  let userId;
  if (existing) userId = existing.id;
  else {
    userId = `usr_${randomToken().slice(0, 24)}`;
    await env.DB.prepare("INSERT INTO users (id, google_sub, email, name, picture, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(userId, claims.sub, String(claims.email), claims.name ?? null, claims.picture ?? null, Date.now()).run();
  }
  const token = randomToken();
  await env.DB.prepare("INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)")
    .bind(token, userId, Date.now() + SESSION_TTL_MS).run();
  await env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(Date.now()).run();
  const back = new URL(returnTo, origin);
  const headers = new Headers({ Location: back.href, "Cache-Control": "no-store" });
  headers.append("Set-Cookie", sessionCookie(token, Math.floor(SESSION_TTL_MS / 1000)));
  headers.append("Set-Cookie", hintCookie(Math.floor(SESSION_TTL_MS / 1000)));
  return new Response(null, { status: 303, headers });
}

export async function handleLogout(request, env) {
  const { DB } = env;
  const clear = [sessionCookie("", 0), hintCookie(0)];
  if (DB) {
    const token = cookiesOf(request)[SESSION_COOKIE];
    if (token) await DB.prepare("DELETE FROM sessions WHERE token = ?").bind(token).run();
  }
  const acceptsHtml = (request.headers.get("accept") ?? "").includes("text/html");
  const isFetch = (request.headers.get("x-requested-with") ?? "").toLowerCase() === "fetch";
  if (acceptsHtml && !isFetch) {
    const headers = new Headers({ Location: new URL("/", originOf(request)).href, "Cache-Control": "no-store" });
    for (const c of clear) headers.append("Set-Cookie", c);
    return new Response(null, { status: 303, headers });
  }
  const headers = new Headers({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  for (const c of clear) headers.append("Set-Cookie", c);
  return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
}
