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
                    <p className="rr-plan-soon">Coming soon — paid restyling is not on sale yet</p>
                  ) : (
                    <Link href="/" className="rr-button rr-button-primary">
                      Open the free editor
                    </Link>
                  )}
                </div>
              );
            })}
          </div>
        </Section>
      ) : null}
      <Sections sections={rest} />
      <FaqBlock faq={content.faq} />
    </PageShell>
  );
}
