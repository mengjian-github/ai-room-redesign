// /ai-room-restyling/ — the paid restyling page. This version launches
// free-first: restyling is announced here (what it will do, how it will work,
// its limits), the free editor is linked by name where the page talks about
// using it, and the sign-up panel says Coming soon rather than pointing at a
// checkout that does not exist yet.
import Link from "next/link";
import { Section, Closing } from "@/components/Layout";
import type { NativeRouteProps } from "./registry";
import { PageShell, Sections, FaqBlock, paras, LastUpdated } from "./Site";

export default function RestylePage({ content }: NativeRouteProps) {
  const tool = content.sections.find((s) => s.id === "tool");
  const rest = content.sections.filter((s) => s.id !== "tool" && s.id !== "faq");

  return (
    <PageShell>
      <Section id="top" level={1} title={content.h1}>
        {tool ? (
          <div className="rr-soon-panel" id="tool" data-state="soon">
            <strong className="rr-status">Coming soon</strong>
            <p>Whole-room restyling will change furniture, finishes and lighting. It is not on sale yet.</p>
            <Link href="/#tool" className="rr-button rr-button-primary">
              Open the free wall color editor
            </Link>
            <p>Preview paint on your own photo today. <Link href="/wall-color-visualizer/">See how it works</Link>.</p>
          </div>
        ) : null}
        <details className="rr-service-info">
          <summary>How the paid service will work</summary>
          {paras(content.heroText ?? "")}
          {tool?.body ? paras(tool.body) : null}
          <p>Sign-in and checkout open with the paid launch.</p>
        </details>
      </Section>
      <Sections sections={rest} />
      <FaqBlock faq={content.faq} intro={content.sections.find(s => s.id === "faq")} />
      <LastUpdated />
      <Closing
        id="back-to-tool"
        title="Try what works today"
        line="The free editor recolors a wall on your own photo, entirely in your browser."
        action={
          <Link href="/" className="rr-button rr-button-primary">
            Open the free wall color editor
          </Link>
        }
      />
    </PageShell>
  );
}
