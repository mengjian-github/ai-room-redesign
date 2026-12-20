import type { NativeRouteProps } from "./registry";
import { PageShell, Sections, FaqBlock, LastUpdated } from "./Site";

/**
 * /change-wall-color-in-photo/ — the step-by-step guide page (role
 * tool_variant). Same family as /wall-color-visualizer/: the same PageShell
 * (skip link, header, main, footer) and section order as every content page,
 * rendering the copy agent's words as they are. This page is content, not a
 * tool: no new controls, upload or checkout here.
 */
export default function ChangeWallColorInPhotoPage({ content }: NativeRouteProps) {
  return (
    <PageShell>
      <Sections sections={content.sections} />
      <FaqBlock faq={content.faq} />
      <LastUpdated />
    </PageShell>
  );
}
