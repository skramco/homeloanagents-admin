import type { Loan } from "../types";
import { loadLoanContexts, polishDrafts, type DraftResult } from "../drafts";
import { gmailConfigured, loadSupportEmailCounted, supportMailbox } from "./gmail";
import { loadSupportTexts, twilioConfigured } from "./twilio";
import { draftReplies } from "./match";
import type { InboundMessage } from "./types";
import { loadHidden } from "../archive";

/** skipped: automated mail (DMARC reports, bounces, no-reply) left out of the inbox. */
export type SourceStatus = { name: string; configured: boolean; count: number; skipped?: number; error: string | null };
export type SupportResult = DraftResult & { sources: SourceStatus[]; mailbox: string };

type Loaded = InboundMessage[] | { messages: InboundMessage[]; skipped: number };

async function source(name: string, configured: boolean, load: () => Promise<Loaded>) {
  if (!configured) return { status: { name, configured, count: 0, error: null } as SourceStatus, messages: [] as InboundMessage[] };
  try {
    const got = await load();
    const messages = Array.isArray(got) ? got : got.messages;
    const skipped = Array.isArray(got) ? 0 : got.skipped;
    return { status: { name, configured, count: messages.length, skipped, error: null } as SourceStatus, messages };
  } catch (err) {
    return { status: { name, configured, count: 0, error: err instanceof Error ? err.message : String(err) } as SourceStatus, messages: [] as InboundMessage[] };
  }
}

/**
 * Support email and texts from the last 7 days, each matched to a loan with a draft reply.
 * Questions a person archived or deleted are left out everywhere (Inbox and Today).
 */
export async function loadSupportInbox(loans: Loan[]): Promise<SupportResult> {
  const [email, text, ctx, hidden] = await Promise.all([
    source("Email (Google Workspace)", gmailConfigured(), loadSupportEmailCounted),
    source("Text (Twilio)", twilioConfigured(), loadSupportTexts),
    loadLoanContexts(loans),
    loadHidden("question"),
  ]);
  const messages = [...email.messages, ...text.messages]
    .filter((m) => !hidden.rows.has(`support-${m.id}`))
    .sort((a, b) => b.at.localeCompare(a.at));
  return {
    drafts: await polishDrafts(draftReplies(messages, loans, ctx.contexts)),
    checked: ctx.checked,
    skipped: ctx.skipped,
    errors: ctx.errors,
    sources: [email.status, text.status],
    mailbox: supportMailbox(),
  };
}
