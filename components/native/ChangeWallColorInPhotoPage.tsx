// /change-wall-color-in-photo/ — the step-by-step how-to for changing a wall's
// color in a photo (tool_variant). The same local wall-recolor engine the
// visualizer runs is set up here, so the copy's own words ("the editor below",
// "the editor is waiting at the top of this page") stay true: the editor is
// the first thing under the lead, followed by the approved copy in its own
// order. No sign-in, no upload, no checkout.
import { Section } from "@/components/Layout";
import type { NativeRouteProps } from "./registry";
import { PageShell, Sections, FaqBlock, paras, LastUpdated, ClosingLink } from "./Site";
import WallRecolor from "./WallRecolor";

const SAMPLE_ROOM = "/images/sample-room.png";

export default function ChangeWallColorInPhotoPage({ content }: NativeRouteProps) {
  const [first, ...rest] = content.sections;

  return (
    <PageShell>
      <Section id="top" level={1} title={content.h1} lead={content.heroText}>
        <section
          id="tool"
          className="rr-tool-band"
          aria-labelledby="tool-title"
          data-capability="wall-recolor"
          data-operation="file-transform"
          data-state="empty"
        >
          <h2 id="tool-title" className="rr-eyebrow-only">
            {first?.title}
          </h2>
          {first ? paras(first.body) : null}
          <WallRecolor sampleSrc={SAMPLE_ROOM} />
        </section>
      </Section>
      <Sections sections={rest} />
      <FaqBlock faq={content.faq} />
      <ClosingLink href="/wall-color-visualizer/">Open the wall color visualizer</ClosingLink>
      <LastUpdated />
    </PageShell>
  );
}
