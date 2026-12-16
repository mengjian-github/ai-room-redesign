// /wall-color-visualizer/ — the paint visualizer page. The existing free
// wall-recolor editor IS the visualizer: it loads a room photo, masks the
// wall, applies real paint colors and exports a PNG, all in the browser. The
// page hands visitors straight to it and answers the paint-buying questions
// around it, in the approved copy's own order and words. Free-first: no
// sign-in, no upload, no checkout.
import Link from "next/link";
import { Section, Closing, inline } from "@/components/Layout";
import { uiStringsFor } from "@/lib/ui-strings";
import siteConfig from "@/lib/site-config.json";
import type { NativeRouteProps } from "./registry";
import { PageShell, Sections, FaqBlock, paras } from "./Site";
import WallRecolor from "./WallRecolor";

const SAMPLE_ROOM = "/images/sample-room.png";

export default function WallColorVisualizerPage({ content }: NativeRouteProps) {
  const t = uiStringsFor(siteConfig.language || "en");

  return (
    <PageShell>
      <Section id="top" level={1} title={content.h1}>
        {paras(content.heroText ?? "")}
        {content.ctas?.length ? (
          <div>
            {content.ctas.map((cta) => (
              <Link key={cta.href} href={cta.href} className="rr-button rr-button-primary">
                {cta.label}
              </Link>
            ))}
          </div>
        ) : null}
      </Section>
      <section
        id="tool"
        className="rr-tool-band"
        aria-labelledby="tool-title"
        data-capability="wall-recolor"
        data-operation="file-transform"
        data-state="empty"
      >
        <h2 id="tool-title" className="rr-eyebrow-only">
          Try the visualizer
        </h2>
        <WallRecolor strings={t} sampleSrc={SAMPLE_ROOM} />
      </section>
      <Sections sections={content.sections} />
      <FaqBlock faq={content.faq} />
      <Closing
        id="whole-room"
        title="Repainting more than one wall?"
        line="AI room restyling recolors walls, floors and furniture together from one photo."
        action={
          <Link href="/ai-room-restyling/" className="rr-button rr-button-primary">
            See AI room restyling
          </Link>
        }
      />
    </PageShell>
  );
}
