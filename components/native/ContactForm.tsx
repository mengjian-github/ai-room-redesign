"use client";
// The contact form: the site's own code posts it to the site's own Worker,
// which stores the message in its D1 database and answers whether it was
// stored. The status line carries that answer.
import { useState, type FormEvent } from "react";

type Labels = {
  email: string;
  emailHint: string;
  message: string;
  messageHint: string;
  send: string;
  sending: string;
};

export function ContactForm({ labels }: { labels: Labels }) {
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setBusy(true);
    setStatus(labels.sending);
    try {
      const response = await fetch("/api/_site/contact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: String(data.get("email") ?? ""),
          message: String(data.get("message") ?? ""),
        }),
      });
      const answer = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (response.ok && answer.ok) {
        setStatus("Message stored. The owner replies by email, usually within two days.");
        form.reset();
      } else {
        setStatus(answer.error ?? "The message was not stored. Please try again.");
      }
    } catch {
      setStatus("The message was not stored. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form data-shipsite-contact className="rr-form" onSubmit={onSubmit}>
      <label className="rr-field">
        <span className="rr-field-label">{labels.email}</span>
        <input type="email" name="email" required autoComplete="email" aria-describedby="contact-email-hint" />
        <span className="rr-field-hint" id="contact-email-hint">
          {labels.emailHint}
        </span>
      </label>
      <label className="rr-field">
        <span className="rr-field-label">{labels.message}</span>
        <textarea name="message" required rows={6} aria-describedby="contact-message-hint" />
        <span className="rr-field-hint" id="contact-message-hint">
          {labels.messageHint}
        </span>
      </label>
      <button type="submit" className="rr-button rr-button-primary" disabled={busy} aria-busy={busy}>
        {labels.send}
      </button>
      <p data-shipsite-status role="status" aria-live="polite" className="rr-form-status">
        {status}
      </p>
    </form>
  );
}
