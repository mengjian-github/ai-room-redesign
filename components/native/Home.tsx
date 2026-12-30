// The home page: the free wall color editor IS the first screen. One compact
// headline line, then the tool filling the screen; the sections that answer
// the questions it leaves follow below, in the approved copy's order.
import Link from "next/link";
import { Section, Closing } from "@/components/Layout";
import { uiStringsFor } from "@/lib/ui-strings";
import siteConfig from "@/lib/site-config.json";
import type { NativeRouteProps } from "./registry";
import { PageShell, Sections, FaqBlock, LastUpdated } from "./Site";
import { MaskDiagram } from "./Diagrams";
import WallRecolor from "./WallRecolor";
import RestyleGateFields from "./RestyleGateFields";

const SAMPLE_ROOM = "/images/sample-room.png";

export default function Home({ content }: NativeRouteProps) {
  const t = uiStringsFor(siteConfig.language || "en");
  const tool = content.sections.find((s) => s.id === "tool");
  const rest = content.sections.filter((s) => s.id !== "tool");
  const closing = rest[rest.length - 1];

  return (
    <PageShell>
      <h1 className="rr-home-title">{content.h1}</h1>
      {tool ? (
        <section
          id="tool"
          className="rr-tool-band"
          aria-labelledby="tool-title"
          data-capability="wall-recolor"
          data-operation="file-transform"
          data-state="empty"
        >
          <h2 id="tool-title" className="rr-eyebrow-only">
            {tool.title}
          </h2>
          <WallRecolor strings={t} sampleSrc={SAMPLE_ROOM} />
        </section>
      ) : null}
      <section
        className="rr-soon-panel rr-home-restyle-status"
        aria-label="AI room restyling availability"
        data-capability="ai-room-restyling"
        data-operation="image-generation"
        data-state="soon"
      >
        <strong className="rr-status">AI room restyling is coming soon.</strong>
        <p>
          Full-room generation is not yet available. The free editor on this page
          recolors the wall you select; it does not replace furniture or change
          the room layout.
        </p>
        <RestyleGateFields sampleSrc={SAMPLE_ROOM} />
        <Link href="/ai-room-restyling/" className="rr-button">
          Read about AI room restyling
        </Link>
      </section>
      <Sections sections={rest} visuals={{ scope: <MaskDiagram /> }} />
      <FaqBlock faq={content.faq} />
      <LastUpdated />
      {closing ? (
        <Closing
          id="back-to-tool"
          title="Paint a wall now"
          line="Pick a photo, tap a wall, choose a color — the photo never leaves your browser."
          action={
            <Link href="#tool" className="rr-button rr-button-primary">
              Choose a photo, paint a wall
            </Link>
          }
        />
      ) : null}
    </PageShell>
  );
}
