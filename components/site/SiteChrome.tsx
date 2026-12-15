// The site's shared header and footer. A server component: it reads the site's
// own config (brand, nav, footer groups) and renders the chrome every page
// composes from. No sign-in and no checkout control anywhere: this site
// launches free first, and its one paid feature has no purchase path today.
// The phone menu is a details/summary drawer, so it needs no client script.
import Link from "next/link";
import siteConfig from "@/lib/site-config.json";

type NavLink = { label: string; href: string };

function brandMark() {
  // eslint-disable-next-line @next/next/no-img-element
  return <img src="/brand/logo.svg" alt="" width={30} height={30} />;
}

export function SiteHeader() {
  const nav: NavLink[] = siteConfig.nav ?? [];
  return (
    <header className="rr-header">
      <div className="rr-header-inner">
        <Link href="/" className="rr-brand" aria-label={siteConfig.brandName}>
          {brandMark()}
          <span className="rr-brand-name">{siteConfig.brandName}</span>
        </Link>
        <nav className="rr-nav" aria-label="Main">
          {nav.map((link) => (
            <Link key={link.href} href={link.href} className="rr-nav-link">
              {link.label}
            </Link>
          ))}
        </nav>
        <div className="rr-header-end">
          <Link href="/" className="rr-cta-link">
            Open the editor
          </Link>
          <details className="rr-menu">
            <summary className="rr-menu-button" aria-label="Menu">
              <span aria-hidden="true">☰</span>
              <span className="rr-menu-label">Menu</span>
            </summary>
            <nav className="rr-mobile-nav" aria-label="Menu">
              {nav.map((link) => (
                <Link key={link.href} href={link.href} className="rr-mobile-link">
                  {link.label}
                </Link>
              ))}
              <Link href="/" className="rr-mobile-link rr-mobile-cta">
                Open the editor
              </Link>
            </nav>
          </details>
        </div>
      </div>
    </header>
  );
}

export function SiteFooter() {
  const groups = siteConfig.footerGroups ?? [];
  return (
    <footer className="rr-footer">
      <div className="rr-footer-inner">
        <div className="rr-footer-brand">
          <Link href="/" className="rr-brand">
            {brandMark()}
            <span className="rr-brand-name">{siteConfig.brandName}</span>
          </Link>
          <p className="rr-footer-note">{siteConfig.footerNote}</p>
        </div>
        <div className="rr-footer-groups">
          {groups.map((group) => (
            <div key={group.title} className="rr-footer-group">
              <h2 className="rr-footer-title">{group.title}</h2>
              <ul className="rr-footer-links">
                {group.links.map((link: NavLink) => (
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
      </div>
      <div className="rr-footer-smallprint">
        <p>
          © {new Date().getFullYear()} {siteConfig.brandName}. The free editor runs on your device;
          photos never leave your browser.
        </p>
      </div>
    </footer>
  );
}
