// The parts every page of this site shares: the shell (skip link, header,
// footer), a renderer for the approved copy's sections, and the FAQ block.
// Server components: they read the page's frozen `content` prop only.
import type { ReactNode } from "react";
import Link from "next/link";
import { Container, Section, Faq, inline } from "@/components/Layout";
import type { PageSection, PageContent, PageTable } from "@/lib/content";
import { SiteHeader, SiteFooter } from "@/components/site/SiteChrome";
import { siteConfig } from "@/lib/site-config";

/** Copy as the plan wrote it: a paragraph per blank-line block, links live. */
export function paras(body: string): ReactNode[] {
  return body
    .split(/\n{2,}/)
    .filter((text) => text.trim())
    .map((text, index) => <p key={index}>{inline(text)}</p>);
}

/** A section's table as the wide half beside its reading column, keeping the scroll frame on a phone. */
export function sectionTable(table: PageTable): ReactNode {
  return (
    <div key="table" className="ss-scroll">
      <table>
        {table.caption ? <caption>{table.caption}</caption> : null}
        <thead>
          <tr>
            {table.columns.map((column) => (
              <th key={column} scope="col">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, index) => (
            <tr key={index}>
              {row.cells.map((cell, cellIndex) => (
                <td key={cellIndex} data-column={table.columns[cellIndex]}>{inline(cell)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The approved sections, in the content file's own order. */
export function Sections({ sections, visuals }: { sections: PageSection[]; visuals?: Record<string, ReactNode> }) {
  return (
    <>
      {sections.map((section) => (
        <Section
          key={section.id}
          id={section.id === "policy" ? "policy-details" : section.id}
          title={section.title}
          aside={section.table ? sectionTable(section.table) : undefined}
        >
          {paras(section.body)}
          {visuals?.[section.id] ?? null}
          {section.steps?.length ? (
            <ol className="rr-steps">
              {section.steps.map((step, index) => (
                <li key={index}><strong>{inline(step.title)}</strong><span>{inline(step.body)}</span></li>
              ))}
            </ol>
          ) : null}
          {section.items?.length ? (
            <ul className="rr-list">
              {section.items.map((item) => (
                <li key={item.title}>
                  <strong>{inline(item.title)}</strong>
                  {item.body ? paras(item.body) : null}
                </li>
              ))}
            </ul>
          ) : null}
        </Section>
      ))}
    </>
  );
}

/** The questions that remain once the page has made its case. */
export function FaqBlock({ faq, id = "faq", intro }: { faq?: PageContent["faq"]; id?: string; intro?: PageSection }) {
  if (!faq?.length) return null;
  return (
    <Section id={id} title={intro?.title || "Frequently asked questions"}>
      {intro?.body ? paras(intro.body) : null}
      <Faq items={faq.map((entry) => ({ question: entry.question, answer: entry.answer }))} />
    </Section>
  );
}

export function LastUpdated() {
  return (
    <Container>
      <p>
        <small>
          Last updated <time dateTime="2026-12-16">December 16, 2026</time>
        </small>
      </p>
    </Container>
  );
}

/** Skip link, header, main, footer: the chrome every page composes from. */
export function PageShell({ children }: { children: ReactNode }) {
  return (
    <>
      <a href="#main" className="rr-skip">
        Skip to content
      </a>
      <SiteHeader config={siteConfig} />
      <main id="main">
        <article>{children}</article>
      </main>
      <SiteFooter config={siteConfig} />
    </>
  );
}

/** The one closing action of a content page: a link in the site's button style. */
export function ClosingLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="rr-button rr-button-primary">
      {children}
    </Link>
  );
}
