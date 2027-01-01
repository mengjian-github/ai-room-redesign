import type { ComponentType } from "react";

import type { Route, SiteConfig } from "../../lib/site-config";

import type { PageContent } from "../../lib/content";

import Home from "./Home";
import RestylePage from "./RestylePage";
import ContactPage from "./ContactPage";
import { LegalPage } from "./LegalPage";
import PricingPage from "./PricingPage";
import WallColorVisualizerPage from "./WallColorVisualizerPage";
import ChangeWallColorInPhotoPage from "./ChangeWallColorInPhotoPage";
import RoomRedesignAIExamplesPage from "./RoomRedesignAIExamplesPage";
import AiRoomDecoratorPage from "./AiRoomDecoratorPage";

// AUTO-COMPOSED by the per-route native authoring pass — entries are
// merged per route from each accepted patch; hand edits are overwritten.
// An unregistered route renders the deterministic composition.

export type NativeRouteProps = {
  route: Route;
  content: PageContent;
  config: SiteConfig;
};

export const nativeRoutes: Record<string, ComponentType<NativeRouteProps>> = {
  "/": Home,
  "/ai-room-restyling/": RestylePage,
  "/contact/": ContactPage,
  "/cookies/": LegalPage,
  "/pricing/": PricingPage,
  "/privacy/": LegalPage,
  "/refund/": LegalPage,
  "/refunds/": LegalPage,
  "/terms/": LegalPage,
  "/wall-color-visualizer/": WallColorVisualizerPage,
  "/change-wall-color-in-photo/": ChangeWallColorInPhotoPage,
  "/room-redesign-ai-examples/": RoomRedesignAIExamplesPage,
  "/ai-room-decorator/": AiRoomDecoratorPage,
};

