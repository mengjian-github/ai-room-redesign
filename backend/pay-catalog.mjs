// The approved pricing contract as code (pricing.md "tiers"), the single
// source the Worker, the checkout route and the offline harness share.
// Prices, periods, modes and intro offers are the contract's own; nothing
// here invents a charge (pricing.md: "unpriced features must not invent one").
//
// mode: "subscription" for a recurring plan, "payment" for a one-time pack.
// period: the billing period the price charges for ("month"/"year"/null).

export const CURRENCY = 'usd';

export const TIERS = [
  {
    id: 'restyle', name: 'Restyle', billing_period: 'month',
    price_usd: 7.99, mode: 'subscription', period: 'month',
    entitlement: { kind: 'monthly', units: 30 },
    intro: { id: 'restyle-intro', price_usd: 4, first_period_only: true, label: 'first month' },
  },
  {
    id: 'restyle-annual', name: 'Restyle', billing_period: 'year',
    price_usd: 79, mode: 'subscription', period: 'year',
    entitlement: { kind: 'monthly', units: 30 },
  },
  {
    id: 'studio', name: 'Studio', billing_period: 'month',
    price_usd: 19.99, mode: 'subscription', period: 'month',
    entitlement: { kind: 'monthly', units: 100 },
  },
  {
    id: 'studio-annual', name: 'Studio', billing_period: 'year',
    price_usd: 199, mode: 'subscription', period: 'year',
    entitlement: { kind: 'monthly', units: 100 },
  },
  {
    id: 'day-pass', name: '24-Hour Pass', billing_period: 'none',
    price_usd: 4.99, mode: 'payment', period: null, pass_days: 1,
    entitlement: { kind: 'window', days: 1, units: 30 },
  },
];

// A tier is buyable only when its Stripe prices are registered for this
// project; empty prices mean the contract is known but no charge can start
// (pricing.md: reject missing_price, never fall back to an amount).
const priceId = (env, tier, period) =>
  (period === 'year' ? env.PRICE_ANNUAL_STRIPE ?? tier.annual_price_id
    : env.PRICE_MONTHLY_STRIPE ?? tier.monthly_price_id) || '';

export function findTier(id) {
  return TIERS.find((tier) => tier.id === String(id ?? '').toLowerCase()) ?? null;
}

/** A price for (tier, period) the contract allows this caller to charge. */
export function priceFor(tier, period, env) {
  if (!tier) return { error: 'unknown_plan' };
  const wanted = period ?? tier.billing_period;
  if (tier.billing_period !== 'none' && wanted !== tier.billing_period) {
    // Annual variants are their own tier; "year" on a monthly tier is wrong.
    return { error: 'wrong_interval' };
  }
  const id = priceId(env, tier, tier.billing_period === 'year' ? 'year' : 'month');
  if (!id) return { error: 'missing_price' };
  return {
    price_id: id,
    mode: tier.mode,
    period: tier.billing_period === 'none' ? null : tier.billing_period,
    amount_usd: tier.price_usd,
    currency: CURRENCY,
  };
}

/** The intro (first-period) price of a tier, or null when it has none. */
export function introFor(tier) {
  return tier?.intro ?? null;
}

/** Which intro offer id this tier accepts, and what it charges. */
export function resolveOffer(tier, offer, env) {
  if (offer == null || offer === '') return { ok: true, offer: null };
  const intro = introFor(tier);
  if (!intro || offer !== intro.id) return { ok: false, error: 'unknown_offer' };
  const base = priceFor(tier, null, env);
  if (base.error) return { ok: false, error: base.error };
  // A first-period price is its own Stripe price: never a computed amount.
  const id = env.PRICE_INTRO_STRIPE ?? tier.intro_price_id ?? '';
  if (!id) return { ok: false, error: 'missing_price' };
  return {
    ok: true,
    offer: intro,
    price: { ...base, price_id: id, amount_usd: intro.price_usd },
  };
}
