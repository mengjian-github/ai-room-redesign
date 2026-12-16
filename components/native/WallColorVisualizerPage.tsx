// /wall-color-visualizer/ — the paint visualizer page. The existing free
// wall-recolor editor IS the visualizer: it loads a room photo, masks the
// wall, applies real paint colors and exports a PNG, all in the browser. The
// page hands visitors straight to it and answers the paint-buying questions
// around it, in the approved copy's own order and words. Free-first: no
// sign-in, no upload, no checkout.
import Link from "next/link";
import { Section, Closing } from "@/components/Layout";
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
      <h1 className="rr-home-title" id="top"><span id="top-title">{content.h1}</span></h1>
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
      <Section id="using-the-visualizer" title="Preview paint on your photo">
        {paras((content.heroText ?? "").replace("of your room below", "of your room above"))}
      </Section>
      <Sections sections={content.sections.map(section => {
        if (section.id === "try-colors") {
          return { ...section, body: section.body.replace(
            "Each wall on your photo is its own selection, so you can test one accent wall, all four walls, or different colors on different walls.",
            "All selected areas share one paint color. To paint another wall a different color, export the PNG, choose Change photo, open that PNG and tap the next wall."
          ) };
        }
        if (section.id === "compare-schemes") {
          return {
            ...section,
            body: section.body.replace(
              "One-tap color schemes pull from the paint palette so you can flip through several combinations without redoing the mask. As a wall color changer it works like flipping paint chips, only on your room: cycle a scheme, judge it, cycle to the next, and keep the winner.",
              "Tap a swatch to try another color on the same selection. Use the Before and After slider to compare the new color with the original photo."
            ),
            items: section.items?.map(item => ({
              ...item,
              body: item.body.replace("every scheme you try", "every color you try"),
            })),
          };
        }
        if (section.id === "from-preview-to-paint") {
          return { ...section, body: section.body.replace("When a color survives every scheme you threw at it", "Once you have chosen a color") };
        }
        return section;
      })} />
      <FaqBlock faq={content.faq} />
      <div className="rr-visualizer-link">
        {content.ctas?.length ? (
          <div>
            {content.ctas.map((cta) => (
              <Link key={cta.href} href={cta.href} className="rr-button rr-button-primary">
                {cta.label}
              </Link>
            ))}
          </div>
        ) : null}
      </div>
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
