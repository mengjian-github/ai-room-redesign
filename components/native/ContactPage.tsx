// The contact page: the message form is where the eye lands — it sits directly
// under the headline, with what to write and what sits outside support on
// either side, in the approved copy's order.
import { Section } from "@/components/Layout";
import { siteConfig } from "@/lib/site-config";
import type { NativeRouteProps } from "./registry";
import { PageShell, Sections, FaqBlock, paras } from "./Site";
import { WriteFlowDiagram } from "./Diagrams";
import { ContactForm } from "./ContactForm";

export default function ContactPage({ content }: NativeRouteProps) {
  return (
    <PageShell>
      <Section id="message" level={1} title={content.h1}>
        {paras(content.heroText ?? "")}
        <p>Email: <a href={`mailto:${siteConfig.contactEmail}`}>{siteConfig.contactEmail}</a></p>
        <ContactForm
          labels={{
            email: "Your email",
            emailHint: "The address the reply goes to.",
            message: "Your message",
            messageHint: "Say what you were doing when it happened.",
            send: "Send message",
            sending: "Sending…",
          }}
        />
      </Section>
      <Sections sections={content.sections} visuals={{ "what-to-write": <WriteFlowDiagram /> }} />
      <FaqBlock faq={content.faq} />
    </PageShell>
  );
}
