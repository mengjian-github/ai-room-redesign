import { Site } from "./Site";
import { PageRenderer } from "../PageRenderer";
import type { NativeRouteProps } from "./registry";

/**
 * How to change wall color in a photo — the step-by-step guide page
 * (role tool_variant). Same family as the wall color visualizer:
 * the same header, footer, type and section components, rendering the
 * copy agent's content verbatim via PageRenderer.
 */
export default function ChangeWallColorInPhotoPage({ route, content, config }: NativeRouteProps) {
  return (
    <Site route={route} config={config}>
      <PageRenderer route={route} content={content} config={config} />
    </Site>
  );
}
