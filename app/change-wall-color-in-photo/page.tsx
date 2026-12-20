import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { siteConfig, resolveRoute } from "@/lib/site-config";
import { loadPageContent } from "@/lib/content-loader";
import { PageRenderer } from "@/components/PageRenderer";

const ROUTE_PATH = "/change-wall-color-in-photo/";

export async function generateMetadata(): Promise<Metadata> {
  const resolved = resolveRoute(ROUTE_PATH);
  const route = resolved?.route;
  const content = route ? await loadPageContent(route.contentKey, route) : null;
  return {
    title: content?.title || route?.title || content?.h1 || siteConfig.title,
    description: (content?.description || route?.description || content?.heroText || content?.h1 || siteConfig.description || "").slice(0, 300),
    robots: { index: route?.index ?? true, follow: true },
  };
}

export default async function ChangeWallColorInPhotoPage() {
  const resolved = resolveRoute(ROUTE_PATH);
  if (!resolved) return notFound();
  const content = await loadPageContent(resolved.route.contentKey, resolved.route);
  return <PageRenderer route={resolved.route} content={content} config={siteConfig} />;
}
