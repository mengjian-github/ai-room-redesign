// /ai-room-restyling/ — the paid restyling page. This version launches
// free-first: restyling is announced here (what it will do, how it will work,
// its limits), the free editor is linked by name where the page talks about
// using it, and the sign-up panel says Coming soon rather than pointing at a
// checkout that does not exist yet.
import Link from "next/link";
import { Section, Closing } from "@/components/Layout";
import type { NativeRouteProps } from "./registry";
import { PageShell, Sections, FaqBlock, paras } from "./Site";

export default function RestylePage({ content }: NativeRouteProps) {
  const tool = content.sections.find((s) => s.id === "tool");
  const rest = content.sections.filter((s) => s.id !== "tool" && s.id !== "faq");

  return (
    <PageShell>
      <Section id="top" level={1} title={content.h1}>
        {paras(content.heroText ?? "")}
      </Section>
      {tool ? (
        <Section id="tool" title={tool.title}>
          {tool.body ? paras(tool.body) : null}
          <div className="rr-soon-panel" data-state="soon">
            <h3>AI room restyling</h3>
            <p>
              Whole-room restyling from a photo — walls, floors, furniture and style — is in final
              preparation and not on sale yet.
            </p>
            <p className="rr-soon-note">Sign-in and checkout open with the paid launch.</p>
            <Link href="/" className="rr-button rr-button-secondary">
              Use the free wall color editor now
            </Link>
            <p>
              Want to preview paint colors on your own room photo first?{" "}
              <Link href="/wall-color-visualizer/">Try the paint color visualizer</Link>.
            </p>
          </div>
        </Section>
      ) : null}
      <Sections sections={rest} />
      <FaqBlock faq={content.faq} intro={content.sections.find(s => s.id === "faq")} />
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
