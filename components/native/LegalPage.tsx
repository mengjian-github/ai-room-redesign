// A legal page (privacy, terms, refunds, cookies, refund): the policy stated
// in the approved copy's order, its questions answered, one way to reach a
// person at the end. All five routes register this one component; the copy
// arrives through the `content` prop.
import Link from "next/link";
import { Section, Closing } from "@/components/Layout";
import { siteConfig } from "@/lib/site-config";
import type { NativeRouteProps } from "./registry";
import { PageShell, Sections, FaqBlock, LastUpdated, paras } from "./Site";

export function LegalPage({ route, content }: NativeRouteProps) {
  return (
    <PageShell>
      <Section id="policy" level={1} title={content.h1}>
        {paras(content.heroText ?? "")}
        <p>Email: <a href={`mailto:${siteConfig.contactEmail}`}>{siteConfig.contactEmail}</a></p>
      </Section>
      <Sections sections={content.sections} />
      <FaqBlock faq={content.faq} />
      {route.path === "/privacy/" ? <LastUpdated /> : null}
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
