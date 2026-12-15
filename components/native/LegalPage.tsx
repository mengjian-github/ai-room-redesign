// A legal page (privacy, terms, refunds, cookies, refund): the policy stated
// in the approved copy's order, its questions answered, one way to reach a
// person at the end. All five routes register this one component; the copy
// arrives through the `content` prop.
import Link from "next/link";
import { Section, Closing } from "@/components/Layout";
import type { NativeRouteProps } from "./registry";
import { PageShell, Sections, FaqBlock, paras } from "./Site";

export function LegalPage({ content }: NativeRouteProps) {
  return (
    <PageShell>
      <Section id="policy" level={1} title={content.h1}>
        {paras(content.heroText ?? "")}
      </Section>
      <Sections sections={content.sections} />
      <FaqBlock faq={content.faq} />
      <Closing
        id="reach-us"
        title="Still have a question?"
        line="Write to the owner about anything on this page — a reply comes from a person, not a ticket system."
        action={
          <Link href="/contact/" className="rr-button rr-button-primary">
            Contact the owner
          </Link>
        }
      />
    </PageShell>
  );
}
