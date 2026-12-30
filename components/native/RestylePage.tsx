// /ai-room-restyling/ — the paid restyling page. This version launches
// free-first: restyling is announced here (what it will do, how it will work,
// its limits), the free editor is linked by name where the page talks about
// using it, and the sign-up panel says Coming soon rather than pointing at a
// checkout that does not exist yet.
import Link from "next/link";
import { Section, Closing } from "@/components/Layout";
import type { NativeRouteProps } from "./registry";
import { PageShell, Sections, FaqBlock, paras, LastUpdated } from "./Site";
import RestyleGateFields from "./RestyleGateFields";

export default function RestylePage({ content }: NativeRouteProps) {
  const tool = content.sections.find((s) => s.id === "tool");
  const rest = content.sections.filter((s) => s.id !== "tool" && s.id !== "faq");

  return (
    <PageShell>
      <Section id="top" level={1} title={content.h1}>
        {tool ? (
          <div
        className="rr-soon-panel"
        id="tool"
        data-capability="ai-room-restyling"
        data-operation="image-generation"
        data-state="soon"
      >
            <strong className="rr-status">Full-room generation is not yet available.</strong>
            <div className="rr-soon-groups">
              <div className="rr-soon-group">
            <h2>Can I restyle my room from a photo today?</h2>
            <p>You can try new wall colors for free. If you want an AI room redesign from photo uploads that replaces your furniture or changes the layout, this editor won’t do that.</p>
            <p>Open a photo of your living room in the browser. Select the beige wall behind your gray sofa, then try a few paint colors.</p>
            <div className="rr-button-row">
              <Link href="/#tool" className="rr-button rr-button-primary">
                Open the free wall color editor
              </Link>
            </div>
            </div>
            <div className="rr-soon-group">
            <h2>What changes in this photo, and what stays put?</h2>
            <p>Choose Sage Green and only the selected wall turns green. The sofa stays gray, the coffee table stays in front of it and the room layout stays the same.</p>
            <p>Compare the green wall with the beige original, then export the recolored photo as a PNG. <Link href="/wall-color-visualizer/">See how it works</Link>.</p>
              </div>
            </div>
          <RestyleGateFields sampleSrc="/images/sample-room.png" />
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
