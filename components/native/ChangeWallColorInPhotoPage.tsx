// The guide to changing a wall's color in a photo. This page is content, not a
// tool: the page's own h1 with one short lead and one way into the editor on
// the home page, then the approved sections in the content file's own order.
import Link from "next/link";
import { Section } from "@/components/Layout";
import type { NativeRouteProps } from "./registry";
import { PageShell, Sections, FaqBlock, LastUpdated } from "./Site";

export default function ChangeWallColorInPhotoPage({ content }: NativeRouteProps) {
  return (
    <PageShell>
      {/* The h1 block is not a reading section (the link's wrapper is not prose), so the page's
          "On this page" index still starts at the first approved section and never lists the h1. */}
      <Section level={1} title={content.h1}>
        <p>{content.description}</p>
        <div>
          <Link href="/#tool" className="rr-button rr-button-primary">
            Open the editor
          </Link>
        </div>
      </Section>
      <Sections sections={content.sections} />
      <FaqBlock faq={content.faq} />
      <LastUpdated />
    </PageShell>
  );
}
