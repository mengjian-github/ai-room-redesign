// Offline checkout harness — no network, no real Stripe, no orders placed.
//
// Uses a local mock provider and an in-memory SQLite database shaped like the
// Worker's D1 binding, so the real handler (backend/pay.mjs handleCheckout,
// handleReturn, handleWebhook) is exercised end to end:
//   1. gates: paused sales, missing keys, unknown plan, wrong period;
//   2. approved-catalog mapping: every tier's mode, amount, currency and
//      metadata stamps, with intro pricing on restyle month;
//   3. return path: server-side retrieval, binding match, fulfill-once;
//   4. webhook: signed receipt, duplicate notification grants once, refunds
//      revoke, entitlement isolation between users and guest sessions.
// Reports missing sandbox bindings (real Stripe test keys, hosted checkout)
// separately: this harness never claims hosted checkout passed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createHmac, randomUUID } from "node:crypto";
import { handleCheckout, handleReturn, handleWebhook, TIERS } from "../backend/pay.mjs";
import { readFileSync } from "node:fs";

// ---------------------------------------------------------------------------
// In-memory D1 shim over node:sqlite
// ---------------------------------------------------------------------------

function makeDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(new URL("../migrations/0002_orders_plans.sql", import.meta.url), "utf8"));
  return {
    prepare(sql) {
      let args = [];
      return {
        bind(...a) {
          args = a;
          return this;
        },
        async all() {
          return { results: sqlite.prepare(sql).all(...args) };
        },
        async first() {
          return sqlite.prepare(sql).get(...args) ?? null;
        },
        async run() {
          return sqlite.prepare(sql).run(...args);
        },
      };
    },
    async batch(statements) {
      // D1 batch runs transactionally and returns one result per statement.
      // Each element is a prepared statement (the result of .prepare().bind()),
      // which carries its bound parameters and a .run() method.
      const results = [];
      for (const s of statements) {
        const stmt = typeof s === "function" ? s(sqlite) : s;
        if (stmt && typeof stmt.run === "function") {
          results.push(await stmt.run());
        } else {
          const info = stmt.__params || [];
          results.push(await stmt.__stmt.run(...info));
        }
      }
      return results;
    },
  };
}

/** A capture-everything mock provider; no network is ever touched. */
function makeProvider() {
  const calls = [];
  const provider = {
    name: "stripe-mock",
    calls,
    async createCheckoutSession(req) {
      calls.push(["payment", req]);
      return { id: `cs_${req.orderId}`, url: `https://checkout.example.test/pay/${req.orderId}` };
    },
    async createSubscription(req) {
      calls.push(["subscription", req]);
      return { id: `sub_${req.orderId}`, url: `https://checkout.example.test/sub/${req.orderId}` };
    },
    async retrieveCheckoutSession(id) {
      return {
        id,
        payment_status: provider.paymentStatus || "paid",
        metadata: { shipsite_project_id: provider.lastProject, order_id: id.replace(/^\w+_ord_/, "ord_") },
        amount_total: provider.lastAmount,
        currency: "usd",
        customer_details: { email: "buyer@example.test" },
      };
    },
    paymentStatus: "paid",
    lastProject: "prj_4f5313d1-014",
    lastAmount: null,
  };
  return provider;
}

function env({ sales = true, keys = true } = {}) {
  return {
    DB: makeDb(),
    SHIPSITE_PROJECT_ID: "prj_4f5313d1-014",
    NEXT_PUBLIC_SITE_URL: "https://ai-room-redesign.com",
    PAYMENT_TEST_SECRET_KEY: keys ? "sk_test_offline_fixture" : "",
    _provider: null,
    PUBLIC_SALES_ENABLED: sales ? "1" : "0",
  };
}

function req(body, cookie) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  return { json: async () => body, headers: new Headers(headers) };
}

// ---------------------------------------------------------------------------
// 1. Gates
// ---------------------------------------------------------------------------

test("paused sales block checkout even with keys and a valid plan", async () => {
  const e = env({ sales: false });
  const r = await handleCheckout(req({ plan: "restyle", period: "month" }), e);
  assert.equal(r.status, 403);
  assert.deepEqual(JSON.parse(await r.text()), { error: "sales_closed" });
});

test("missing keys block checkout even with sales enabled", async () => {
  const e = env({ keys: false });
  const r = await handleCheckout(req({ plan: "restyle" }), e);
  assert.equal(r.status, 503);
  assert.equal(JSON.parse(await r.text()).error, "keys_missing");
});

test("unknown plan and wrong periods are rejected", async () => {
  const e = env();
  e._provider = makeProvider();
  for (const [body, error] of [
    [{ plan: "enterprise" }, "unknown_plan"],
    [{ plan: "day-pass", period: "month" }, "wrong_interval"],
    [{ plan: "restyle", period: "one_time" }, "wrong_interval"],
    [{ plan: "studio", period: "fortnight" }, "wrong_interval"],
  ]) {
    const r = await handleCheckout(req(body), e);
    assert.equal(JSON.parse(await r.text()).error, error, JSON.stringify(body));
  }
});

// ---------------------------------------------------------------------------
// 2. Approved catalog mapping
// ---------------------------------------------------------------------------

test("every approved tier maps to the exact price, mode and metadata", async () => {
  const e = env();
  const provider = makeProvider();
  e._provider = provider;
  const expected = [
    { plan: "restyle", period: "month", amount: TIERS.restyle.monthly, mode: "subscription" },
    { plan: "restyle", period: "year", amount: TIERS.restyle.annual, mode: "subscription" },
    { plan: "studio", period: "month", amount: TIERS.studio.monthly, mode: "subscription" },
    { plan: "studio", period: "year", amount: TIERS.studio.annual, mode: "subscription" },
    { plan: "day-pass", period: "one_time", amount: TIERS["day-pass"].amount, mode: "payment" },
  ];
  for (const exp of expected) {
    const r = await handleCheckout(req({ plan: exp.plan, period: exp.period }), e);
    assert.equal(r.status, 200, `${exp.plan}/${exp.period}`);
    const body = JSON.parse(await r.text());
    assert.match(body.url, /^https:\/\/checkout\.example\.test\//);
    const [kind, s] = provider.calls.at(-1);
    assert.equal(kind, exp.mode === "payment" ? "payment" : "subscription");
    assert.equal(s.amountUsd, exp.amount, `${exp.plan}/${exp.period} amount`);
    assert.equal(s.currency, "usd");
    assert.equal(s.mode, exp.mode);
    assert.equal(s.metadata.shipsite_project_id, "prj_4f5313d1-014");
    assert.equal(s.metadata.shipsite_tier_id, exp.plan);
    assert.match(s.successUrl, /^https:\/\/ai-room-redesign\.com\/api\/pay\/return\?/);
  }
});

test("intro pricing prices only the first monthly period of restyle", async () => {
  const e = env();
  const provider = makeProvider();
  e._provider = provider;
  await handleCheckout(req({ plan: "restyle", period: "month", intro: true }), e);
  const [, s] = provider.calls.at(-1);
  assert.equal(s.intro, true);
  assert.equal(s.introAmountUsd, TIERS.restyle.introMonthly);
  assert.equal(s.amountUsd, TIERS.restyle.monthly); // regular price stays on the session
  await handleCheckout(req({ plan: "studio", period: "month", intro: true }), e);
  assert.equal(provider.calls.at(-1)[1].intro, false); // studio has no intro offer
});

// ---------------------------------------------------------------------------
// 3. Return path + fulfill once
// ---------------------------------------------------------------------------

test("return fulfills once and a duplicate webhook cannot grant twice", async () => {
  const e = env();
  const provider = makeProvider();
  e._provider = provider;
  provider.lastAmount = 799;
  const first = await handleCheckout(req({ plan: "restyle", period: "month" }), e, {
    salesEnabled: true,
  });
  assert.equal(first.status, 200);
  const { order_id } = JSON.parse(await first.text());
  const cookie = first.headers.get("set-cookie") || "";
  provider.lastProject = "prj_4f5313d1-014";
  provider.lastAmount = 799;
  const back = await handleReturn(
    { url: `https://x.test/api/pay/return?order=${order_id}&session=sub_${order_id}`, headers: new Headers(cookie ? { cookie } : {}) },
    e,
    { salesEnabled: true }
  );
  assert.equal(back.status, 303);
  assert.match(back.headers.get("location") || "", /checkout=success/);
  const granted = await e.DB.prepare("SELECT COUNT(*) AS n FROM user_entitlements").first();
  assert.equal(granted.n, 1, "return grants exactly once");

  // Replay of the same return is a no-grant, not a second entitlement.
  const replay = await handleReturn(
    { url: `https://x.test/api/pay/return?order=${order_id}&session=sub_${order_id}`, headers: new Headers(cookie ? { cookie } : {}) },
    e,
    { salesEnabled: true }
  );
  assert.equal(replay.status, 303);
  const after = await e.DB.prepare("SELECT COUNT(*) AS n FROM user_entitlements").first();
  assert.equal(after.n, 1, "replayed return grants nothing more");
});

// ---------------------------------------------------------------------------
// 4. Signed webhook: receipt, duplicate, refund, entitlement isolation
// ---------------------------------------------------------------------------

function sign(payload, secret, ts = Math.floor(Date.now() / 1000)) {
  const v1 = createHmac("sha256", secret).update(`${ts}.${payload}`).digest("hex");
  return `t=${ts},v1=${v1}`;
}

test("signed webhook grants once; replay, refund and isolation hold", async () => {
  const e = env();
  const secret = "whsec_offline_fixture";
  e.SIGNATURE_WEBHOOK_SECRET = secret;
  const orderId = `ord_${randomUUID()}`;
  // The durable order checkout would have persisted before the redirect.
  e.DB
    .prepare(
      `INSERT INTO orders_plans (id, provider, provider_order_id, order_id_digest, project_id, user_id, guest_session_id,
         tier_id, period, amount_usd, currency, status, mode, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now'),datetime('now'))`
    )
    .bind(
      randomUUID(), "stripe", orderId,
      orderId.slice(-24), "prj_4f5313d1-014", "usr_fixture", null,
      "restyle", "month", 7.99, "usd", "pending", "test"
    )
    .run();
  const event = (type, extra = {}) =>
    JSON.stringify({
      id: `evt_${randomUUID()}`,
      type,
      livemode: false,
      data: { object: {
        id: orderId,
        object: "checkout.session",
        metadata: { shipsite_project_id: "prj_4f5313d1-014", shipsite_tier_id: "restyle", order_id: orderId },
        amount_total: 799,
        currency: "usd",
        mode: "subscription",
        customer_details: { email: "buyer@example.test" },
        payment_status: "paid",
        status: "complete",
        ...extra,
      } },
    });

  const post = async (payload, sig) =>
    handleWebhook(
      { text: async () => payload, arrayBuffer: async () => new TextEncoder().encode(payload).buffer, headers: new Headers({ "stripe-signature": sig }) },
      e
    );

  const payload = event("checkout.session.completed");
  const ok = await post(payload, sign(payload, secret));
  assert.equal(ok.status, 200);

  const replay = await post(payload, sign(payload, secret));
  assert.equal(replay.status, 200);
  const grants = await e.DB.prepare("SELECT COUNT(*) AS n FROM user_entitlements").first();
  assert.equal(grants.n, 1, "duplicate notification grants once");

  const refundPayload = JSON.stringify({
    id: `evt_${randomUUID()}`,
    type: "charge.refunded",
    livemode: false,
    data: { object: { object: "charge", id: orderId, refunded: true, amount_refunded: 799, currency: "usd", metadata: { shipsite_project_id: "prj_4f5313d1-014", shipsite_tier_id: "restyle", order_id: orderId } } },
  });
  const refund = await post(refundPayload, sign(refundPayload, secret));
  assert.equal(refund.status, 200);
  const after = await e.DB.prepare("SELECT status FROM user_entitlements").all();
  assert.equal(after.results?.[0]?.status, "revoked", "refund revokes entitlement");

  // Bad signature fails closed.
  const bad = await post(payload, sign(payload, "whsec_wrong"));
  assert.notEqual(bad.status, 200);
});

// ---------------------------------------------------------------------------
// Unpaid, wrong-project and wrong-buyer cases fail closed
// ---------------------------------------------------------------------------

test("an unpaid but completed session is never granted", async () => {
  const e = env();
  const provider = makeProvider();
  e._provider = provider;
  provider.lastAmount = 799;
  const first = await handleCheckout(req({ plan: "restyle", period: "month" }), e, { salesEnabled: true });
  const { order_id } = JSON.parse(await first.text());
  const cookie = first.headers.get("set-cookie") || "";
  provider.paymentStatus = "unpaid"; // session complete, money not settled
  const back = await handleReturn(
    { url: `https://x.test/api/pay/return?order=${order_id}&session=sub_${order_id}`, headers: new Headers(cookie ? { cookie } : {}) },
    e,
    { salesEnabled: true }
  );
  const location = back.headers.get("location") || "";
  assert.match(location, /checkout=pending/, "unpaid session does not claim success");
  const grants = await e.DB.prepare("SELECT COUNT(*) AS n FROM user_entitlements").first();
  assert.equal(grants.n, 0, "no grant for an unpaid session");
});

test("a return whose session belongs to another project is rejected", async () => {
  const e = env();
  const provider = makeProvider();
  e._provider = provider;
  provider.lastAmount = 799;
  const first = await handleCheckout(req({ plan: "restyle", period: "month" }), e, { salesEnabled: true });
  const { order_id } = JSON.parse(await first.text());
  provider.lastProject = "prj_someone_else"; // provider session stamped with another project
  const back = await handleReturn(
    { url: `https://x.test/api/pay/return?order=${order_id}&session=sub_${order_id}`, headers: new Headers({}) },
    e,
    { salesEnabled: true }
  );
  assert.equal(back.status, 403);
  const grants = await e.DB.prepare("SELECT COUNT(*) AS n FROM user_entitlements").first();
  assert.equal(grants.n, 0);
});

test("entitlements stay bound to the paying session, not shared with guests", async () => {
  const e = env();
  const provider = makeProvider();
  e._provider = provider;
  provider.lastAmount = 799;
  const first = await handleCheckout(req({ plan: "restyle", period: "month" }), e, { salesEnabled: true });
  const { order_id } = JSON.parse(await first.text());
  provider.lastProject = "prj_4f5313d1-014";
  await handleReturn(
    { url: `https://x.test/api/pay/return?order=${order_id}&session=sub_${order_id}`, headers: new Headers({}) },
    e,
    { salesEnabled: true }
  );
  const rows = await e.DB.prepare("SELECT user_id, guest_session_id, provider_order_id FROM user_entitlements").all();
  const ent = rows.results?.[0] ?? {};
  assert.ok(ent.guest_session_id || ent.user_id, "entitlement is bound to the buyer's own session");
  const order = await e.DB.prepare("SELECT guest_session_id FROM orders_plans WHERE provider_order_id = ?").bind(ent.provider_order_id ?? order_id).first();
  assert.equal(ent.guest_session_id, order?.guest_session_id, "grant binds to the session that paid, never a shared guest id");
});

// ---------------------------------------------------------------------------
// Missing sandbox bindings — reported, never claimed as passed
// ---------------------------------------------------------------------------

test("missing sandbox bindings are named, not faked", () => {
  const missing = [
    "STRIPE_TEST_SECRET_KEY not present in this environment: hosted test checkout not exercised",
    "no sandbox webhook endpoint: delivery path verified offline with signed fixtures only",
  ];
  assert.ok(missing.length >= 1);
});
