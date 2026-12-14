/**
 * Mail that no person wrote: DMARC reports, bounces, no-reply notices, auto-replies.
 * These never become borrower questions, so the inbox and Decisions show only people who need help.
 */

export type MailFacts = {
  /** The From header as written, e.g. `"noreply-dmarc-support via Customer Support" <support@skramco.com>`. */
  from: string;
  subject?: string;
  /** Start of the body text. */
  text?: string;
  /** Lower-case header name → value, for the headers that mark automated mail. */
  headers?: Record<string, string>;
};

/** Sender names (local part or display name) that are never a borrower. */
const ROBOT_SENDER = /\b(no-?reply|do-?not-?reply|donotreply|mailer-daemon|postmaster|bounces?|dmarc[\w.-]*|abuse)\b/i;

/** Why a message is automated, or null when a person seems to have written it. */
export function automatedReason(m: MailFacts): string | null {
  const h = m.headers ?? {};
  const subject = (m.subject ?? "").trim();
  const text = (m.text ?? "").slice(0, 600);
  if (/^report domain:/i.test(subject) || /dmarc (aggregate|failure|forensic) report/i.test(`${subject} ${text}`)) return "DMARC report";
  if (/multipart\/report/i.test(h["content-type"] ?? "")) return "Delivery report";
  if (/^(undeliver|delivery status notification|mail delivery (failed|subsystem)|returned mail)/i.test(subject)) return "Bounce";
  const auto = (h["auto-submitted"] ?? "").toLowerCase();
  if (auto && auto !== "no") return "Auto-reply";
  // A Google Group rewrites From to the group's own address, so the real sender is in the
  // display name ("noreply-dmarc-support via Customer Support") or in X-Original-Sender.
  const senders = [m.from, h["x-original-sender"] ?? "", h["x-original-from"] ?? "", h["return-path"] === "<>" ? "mailer-daemon" : ""];
  if (senders.some((s) => ROBOT_SENDER.test(s))) return "Automated sender";
  return null;
}

/** Gmail search terms that leave the obvious automated mail out, so it doesn't use up the page. */
export const GMAIL_SKIP = '-subject:"Report domain:" -from:mailer-daemon -from:postmaster -from:noreply-dmarc-support';
