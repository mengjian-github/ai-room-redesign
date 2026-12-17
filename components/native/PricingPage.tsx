import Link from "next/link";
import WeeklyResults from "./WeeklyResults";
import { Section, Plans, PlanCard, inline } from "@/components/Layout";
import type { NativeRouteProps } from "./registry";
import { PageShell, Sections, FaqBlock, paras } from "./Site";

export default function PricingPage({ content }: NativeRouteProps) {
  const plans = content.sections.find(s => s.id === "plans");
  const rest = content.sections.filter(s => s.id !== "plans" && s.id !== "faq");
  const intro = content.sections.find(s => s.id === "faq");
  const cards: {title: string; body?: string; items?: string[]}[] = plans?.items ?? [];
  const hasAnnual = cards.some(card => /yearly/i.test(card.title));

  return (
    <PageShell>
      <Section id="top" className="rr-pricing-head" level={1} title={content.h1}>
        <p>Try a wall color for free. Whole-room restyling plans are coming soon.</p>
      </Section>
      {plans ? (
        <Section id="plans" className="rr-price-options" title={plans.title}>
          <Plans periods={hasAnnual ? { month: "Monthly", year: "Yearly", label: "Billing period" } : undefined}>
            {cards.map(plan => {
              const body = plan.body ?? "";
              const price = body.match(/^\$\d+(?:\.\d{1,2})?/)?.[0];
              const paid = Boolean(price);
              const pass = /pass/i.test(plan.title);
              const yearly = /yearly/i.test(plan.title);
              const name = plan.title.split(" — ")[0].replace(/ yearly$/i, "");
              const featured = name === "Restyle";
              const trial = /first month/i.test(body);
              const cadence = !paid ? "" : pass ? "once" : trial ? "first month" : yearly ? "/ mo avg." : "/ month";
              const details = !paid ? body : body.slice(price!.length)
                .replace(/^ for your first month for new customers, then /i, "For new customers, then ")
                .replace(/^ a month, billed /i, "Billed ")
                .replace(/^ a month for /i, "")
                .replace(/^ once for /i, "");
              return (
                <PlanCard key={plan.title}
                  name={name} price={price ?? "$0"} period={cadence} terms={inline(details)}
                  billing={hasAnnual && paid && !pass ? yearly ? "year" : "month" : undefined}
                  featured={featured}>
                  {plan.items?.length ? <ul className="rr-plan-list">{plan.items.map((line, i) => <li key={i}>{inline(line)}</li>)}</ul> : null}
                  {paid ? <span className="rr-plan-soon">Coming soon</span> :
                    <Link href="/" className="rr-button rr-button-primary">Open the free editor</Link>}
                </PlanCard>
              );
            })}
          </Plans>
          <div className="rr-billing-details">
            <h3>Billing details</h3>
            {paras((content.heroText ?? "").replace("the plans below sell", "the paid plans cover"))}
            <p>The introductory Restyle price is for new customers. The next month costs $7.99. Restyle yearly is a single $79 payment and Studio yearly is a single $199 payment.</p>
            <p>Switch between monthly and yearly at any time. Changes apply at the next renewal. Unused monthly restyles do not carry over.</p>
            <p className="rr-plan-terms">
              Paid plans can be cancelled anytime from your account's billing settings, and you keep access until the end of the period you paid for — see the <Link href="/refunds/">refund policy</Link>. Buying the 24-Hour Pass starts its clock: all 30 restyles land in one account and expire 24 hours after checkout, so buy it only when you are ready to restyle.
            </p>
            <WeeklyResults />
          </div>
        </Section>
      ) : null}
      <Sections sections={rest} />
      <FaqBlock faq={content.faq} intro={intro} />
      <p className="ss-container"><small>Last updated <time dateTime="2026-12-16">December 16, 2026</time></small></p>
    </PageShell>
  );
}

