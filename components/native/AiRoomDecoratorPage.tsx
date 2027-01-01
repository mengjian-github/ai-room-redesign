// /ai-room-decorator/ — the owner-requested guide. Content, not a tool: the
// h1 with one short lead and one way into the free editor on the home page,
// then the approved sections (comparison table, walkthrough steps, FAQ) in
// the content file's own order.
import Link from "next/link";
import { Section } from "@/components/Layout";
import type { NativeRouteProps } from "./registry";
import { PageShell, Sections, FaqBlock, LastUpdated, paras } from "./Site";

export default function AiRoomDecoratorPage({ content }: NativeRouteProps) {
  return (
    <PageShell>
      {/* The h1 block is not a reading section (the CTA's wrapper is not prose), so
          the page's "On this page" index starts at the first approved section. */}
      <Section level={1} title={content.h1}>
        <p>{content.description}</p>
        {paras(content.heroText ?? "")}
        <div>
          {content.ctas?.map((cta) => (
            <Link
              key={cta.href}
              href={cta.href}
              className={`rr-button${cta.primary ? " rr-button-primary" : ""}`}
            >
              {cta.label}
            </Link>
          ))}
        </div>
      </Section>
      <Sections sections={content.sections} />
      <FaqBlock faq={content.faq} />
      <Section id="try-the-tool" title="Recolor your room photo's walls now">
        <p>
          The free wall color editor runs on this site's home page: load a photo, tap the
          wall, pick a color and export the result — all in your browser, with no sign-up.
          For worked before-and-after cases, see the{" "}
          <Link href="/room-redesign-ai-examples/">room redesign AI examples</Link>.
        </p>
        <div>
          <Link href="/#tool" className="rr-button rr-button-primary">
            Open the free wall color editor
          </Link>
        </div>
      </Section>
      <LastUpdated />
    </PageShell>
  );
}
