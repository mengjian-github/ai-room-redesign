"use client";
// The site's own chrome: header (logo, compact nav, phone drawer) and footer
// (brand colour band, the footer groups, the smallprint). The chrome contract
// applies: SiteHeader takes config: SiteConfig, paints config.brandLogo as
// img.brand-logo, sets aria-current from usePathname (currentPath optional),
import launch from "../../lib/site-config.json";
import { AccountArea } from "../AccountArea";
// and SiteFooter renders config.footerGroups.
import { useEffect } from "react";
import { usePathname } from "next/navigation";
import Link from "next/link";
import type { SiteConfig } from "@/lib/site-config";

type ChromeProps = { config: SiteConfig; currentPath?: string };

// Bring the tool (#tool) into view and hand keyboard focus to its primary
// input. The section may still be mounting, so one frame of retry is allowed.
function focusAndScrollToTool() {
  const tool = document.getElementById("tool");
  if (!tool) {
    requestAnimationFrame(() => {
      const retry = document.getElementById("tool");
      if (retry) focusAndScrollToToolIn(retry);
    });
    return;
  }
  focusAndScrollToToolIn(tool);
}

function focusAndScrollToToolIn(tool: HTMLElement) {
  tool.scrollIntoView({ behavior: "smooth", block: "start" });
  const target =
    tool.querySelector<HTMLElement>('input[type="file"]') ??
    tool.querySelector<HTMLElement>("button:not([disabled]), [tabindex=\"0\"]");
  if (target) {
    target.focus();
  } else {
    tool.tabIndex = -1;
    tool.focus();
  }
}

function isCurrent(href: string, current: string): boolean {
  if (href === "/") return current === "/" || current === "";
  return current === href || current === href.replace(/\/$/, "");
}

export function SiteHeader({ config, currentPath }: ChromeProps) {
  const pathname = usePathname();
  const current = currentPath ?? pathname ?? "";
  const editorHref = isCurrent("/wall-color-visualizer/", current) ? "#tool" : "/#tool";
  // Both CTAs point at #tool from the home page (/) and the visualizer page:
  // answer the click at once instead of waiting for Next.js Link navigation.
  const samePageTool = current === "/" || current === "/wall-color-visualizer/";
  const jumpToTool = (e: React.MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    window.history.replaceState(null, "", "#tool");
    focusAndScrollToTool();
  };
  // Arriving at /#tool or /wall-color-visualizer/#tool (from another page or a
  // refresh) scrolls to and focuses the uploader once #tool has mounted.
  useEffect(() => {
    if (window.location.hash !== "#tool") return;
    focusAndScrollToTool();
    const onHashChange = () => {
      if (window.location.hash === "#tool") focusAndScrollToTool();
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);
  return (
    <header className="rr-header">
      <div className="rr-header-inner">
        <Link href="/" className="rr-brand" aria-label={config.brandName}>
          {config.brandLogo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img className="brand-logo" src={config.brandLogo} alt="" width={28} height={28} />
          ) : null}
          <span>{config.brandName}</span>
        </Link>
        <nav className="rr-nav" aria-label="Main">
          {config.nav.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="rr-nav-link"
              aria-current={isCurrent(item.href, current) ? "page" : undefined}
            >
              {item.label}
            </Link>
          ))}
        </nav>
        <div className="rr-header-end">
          {!(launch as {freeFirstLaunch?: {deferred?: string[]}}).freeFirstLaunch?.deferred?.includes("google_sign_in") && <AccountArea />}
          <Link
            href={editorHref}
            className="rr-cta-link"
            onClick={samePageTool ? jumpToTool : undefined}
          >
            Open the editor
          </Link>
          <details className="rr-menu" onKeyDown={e => {
            if (e.key === "Escape") {
              e.currentTarget.open = false;
              e.currentTarget.querySelector("summary")?.focus();
            }
          }}>
            <summary className="rr-menu-button" aria-label="Menu">
              <span aria-hidden="true">☰</span>
              <span className="rr-menu-label">Menu</span>
            </summary>
            <nav className="rr-mobile-nav" aria-label="Menu" onClick={e => {
              if ((e.target as Element).closest("a")) e.currentTarget.closest("details")?.removeAttribute("open");
            }}>
              {config.nav.map((item) => (
                <Link key={item.href} href={item.href} className="rr-mobile-link">
                  {item.label}
                </Link>
              ))}
              <Link
                href={editorHref}
                className="rr-mobile-link rr-mobile-cta"
                onClick={samePageTool ? jumpToTool : undefined}
              >
                Open the editor
              </Link>
            </nav>
          </details>
        </div>
      </div>
    </header>
  );
}

export function SiteFooter({ config }: ChromeProps) {
  return (
    <footer className="rr-footer">
      <div className="rr-footer-inner">
        <div className="rr-footer-brand">
          <Link href="/" className="rr-brand">
            {config.brandLogo ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img className="brand-logo" src={config.brandLogo} alt="" width={28} height={28} />
            ) : null}
            <span className="rr-brand-name">{config.brandName}</span>
          </Link>
          <a className="rr-footer-link" style={{ overflowWrap: "anywhere" }} href={`mailto:${config.contactEmail}`}>{config.contactEmail}</a>
          {config.footerNote ? <p className="rr-footer-note">{config.footerNote}</p> : null}
        </div>
        {(config.footerGroups ?? []).map((group) => (
          <div key={group.title}>
            <h2 className="rr-footer-title">{group.title}</h2>
            <ul className="rr-footer-links">
              {group.links.map((link) => (
                <li key={link.href}>
                  <Link href={link.href} className="rr-footer-link">
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="rr-footer-smallprint">
        <p>
          © {new Date().getFullYear()} {config.brandName}. The free editor runs on your device;
          photos never leave your browser.
        </p>
      </div>
    </footer>
  );
}
