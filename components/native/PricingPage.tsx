// The pricing page: conventional and scannable — the free plan and the paid
// restyling tiers side by side, each with what it includes and one call to
// action, the comparison table from the approved copy, the FAQ below. This
// version launches free-first: paid restyling is announced, not sold, so its
// buttons say Coming soon instead of pointing at a checkout that does not
// exist yet (owner-accounts.md, free-first launch).
import Link from "next/link";
import { Section, inline } from "@/components/Layout";
import type { NativeRouteProps } from "./registry";
import { PageShell, Sections, FaqBlock, paras } from "./Site";
import WeeklyResults from "./WeeklyResults";

/** One buying fact per paid tier — details the cards' lists do not carry. */
function planNote(title: string): string {
  return title.startsWith("Restyle — one or two rooms")
    ? "Coming soon — paid restyling is not on sale yet. When it is: new customers pay $4 for the first month, then $7.99/month, and you can cancel anytime in your account's billing settings, keeping access until the end of the period you paid for."
    : title === "Restyle yearly"
      ? "Charged once — a single $79 payment a year, not twelve monthly ones."
      : title.startsWith("Studio — heavy users")
        ? "Switch between monthly and yearly at any time; the change applies from your next renewal, never mid-cycle."
        : title === "Studio yearly"
          ? "Renews as one $199 charge a year; unused restyles reset each cycle and do not roll over."
          : "A one-time purchase: pay once, use the 30 restyles within 24 hours, nothing to cancel.";
}

export default function PricingPage({ content }: NativeRouteProps) {
  const plans = content.sections.find((s) => s.id === "plans");
  const rest = content.sections.filter((s) => s.id !== "plans");

  return (
    <PageShell>
      <Section id="top" level={1} title={content.h1}>
        {paras(content.heroText ?? "")}
      </Section>
      {plans ? (
        <Section id="plans" title={plans.title}>
          {plans.body ? paras(plans.body) : null}
          <div className="rr-plans">
            {(plans.items ?? []).map((plan: { title: string; body?: string; items?: string[] }, index: number) => {
              const paid = String(plan.body ?? "").toLowerCase().includes("$");
              return (
                <div className={paid ? "rr-plan rr-plan-paid" : "rr-plan rr-plan-free"} key={index}>
                  <h3>{plan.title}</h3>
                  <p className="rr-plan-price">{plan.body ? inline(plan.body) : null}</p>
                  {plan.items?.length ? (
                    <ul className="rr-plan-list">
                      {plan.items.map((line, i) => (
                      <li key={i}>{inline(line)}</li>
                      ))}
                    </ul>
                  ) : null}
                  {paid ? (
                    <button type="button" aria-disabled="true" className="rr-button">
                      Coming soon
                    </button>
                  ) : (
                    <Link href="/" className="rr-button rr-button-primary">
                      Open the free editor
                    </Link>
                  )}
                </div>
              );
            })}
          </div>
          {/* The paid tiers' notes sit beside the cards as one aside at the
              page's reading measure: the "coming soon" fact is stated once,
              on the recommended paid tier where the visitor decides; each
              other note answers a different question about buying. */}
          <dl className="rr-plan-notes">
            {(plans.items ?? [])
              .filter((plan) => String(plan.body ?? "").includes("$"))
              .map((plan) => (
                <div key={plan.title}>
                  <dt>{plan.title}</dt>
                  <dd>{planNote(plan.title)}</dd>
                </div>
              ))}
          </dl>
          {/* Trust, beside the offer: how to stop paying, and the real
              results count from the site's own event store — an honest 0
              stays a 0. */}
          <p className="rr-plan-terms">
            Paid plans can be cancelled anytime from your account's billing settings, and you keep access until the end of the period you paid for — see the <Link href="/refunds/">refund policy</Link>. Buying the 24-Hour Pass starts its clock: all 30 restyles land in one account and expire 24 hours after checkout, so buy it only when you are ready to restyle.
          </p>
          <WeeklyResults />
        </Section>
      ) : null}
      <Sections sections={rest} />
      <FaqBlock faq={content.faq} />
    </PageShell>
  );
}
