// Examples of the verified local wall-recolor capability: three worked cases
// (living room, bedroom, accent wall), each naming the original wall tone, the
// target palette and the light/shadow texture the recolor keeps. Content, not a
// tool: the page's own h1 and lead with the free editor and visualizer as the
// way in, then the approved sections in the content file's own order.
import { Section } from "@/components/Layout";
import type { NativeRouteProps } from "./registry";
import { PageShell, Sections, FaqBlock, LastUpdated, paras } from "./Site";

export default function RoomRedesignAIExamplesPage({ content }: NativeRouteProps) {
  return (
    <PageShell>
      {/* The h1 block is not a reading section (the CTAs' wrapper is not prose), so the page's
          "On this page" index still starts at the first approved section and never lists the h1. */}
      <Section level={1} title={content.h1}>
        {paras(content.heroText)}
        <div>
          {content.ctas?.map((cta) => (
            <a
              key={cta.href}
              href={cta.href}
              className={`rr-button${cta.primary ? " rr-button-primary" : ""}`}
            >
              {cta.label}
            </a>
          ))}
        </div>
      </Section>
      <Sections sections={content.sections} />
      <FaqBlock faq={content.faq} />
      <LastUpdated />
    </PageShell>
  );
}
