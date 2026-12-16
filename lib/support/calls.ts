/**
 * Phone calls from borrowers who already have a loan with us.
 *
 * A call whose phone or email is on an existing loan (or a caller the voice agent verified during
 * the call) is a support question about that loan, not a new lead. It shows in the Inbox with a
 * status email drafted to the email already on the loan, for a person to approve.
 */

import { SIGN_OFF, monitor, statusUpdateCore, str, type Draft, type LoanContext } from "../drafts";
import { getSupabaseAdmin, type CallLeadRow } from "../supabase/admin";
import { vestaIdOfLoan } from "../vesta/loan-cache";
import type { VestaEnv } from "../vesta/config";
import { candidateFromVesta, matchCallToLoan, type CallerCandidate } from "./caller-match";
import { loadVoiceRequests, type VoiceRequest } from "./callers";

const configured = () => Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);

/** Voice-agent calls from the last `days` days, newest first. */
export async function loadRecentCalls(days = 7): Promise<CallLeadRow[]> {
  if (!configured()) return [];
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const { data, error } = await getSupabaseAdmin()
    .from("call_leads")
    .select("id, call_id, phone, email, name, transcript, summary, recap_sent_at, created_at")
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(300);
  return error ? [] : ((data ?? []) as CallLeadRow[]);
}

export const candidatesFromContexts = (contexts: LoanContext[]): CallerCandidate[] => contexts.map((c) => candidateFromVesta(vestaIdOfLoan(c.loan), c.vLoan));

export type ExistingBorrowerCall = {
  /** Draft and archive id: support-call-<call id>. */
  id: string;
  context: LoanContext;
  call: CallLeadRow | null;
  request: VoiceRequest | null;
  by: string;
  at: string;
};

/**
 * Pairs each call (and each status email asked for during a call) with the existing loan it is
 * about. Calls that match no loan are left out: they are new leads.
 */
export function existingBorrowerCalls(calls: CallLeadRow[], requests: VoiceRequest[], contexts: LoanContext[]): ExistingBorrowerCall[] {
  const candidates = candidatesFromContexts(contexts);
  const ctxById = new Map(contexts.map((c) => [vestaIdOfLoan(c.loan), c]));
  const out = new Map<string, ExistingBorrowerCall>();

  for (const call of calls) {
    const m = matchCallToLoan(call, candidates);
    const ctx = m && ctxById.get(m.candidate.vestaId);
    if (!m || !ctx) continue;
    out.set(call.call_id, { id: `support-call-${call.call_id}`, context: ctx, call, request: null, by: m.by, at: call.created_at });
  }
  for (const r of requests) {
    const ctx = ctxById.get(r.vestaId.toLowerCase());
    if (!ctx) continue;
    const by = "Verified on the call by the voice agent";
    const day = r.at.slice(0, 10);
    // The same call, or another call about the same loan that day: one email, not two.
    const same = (r.callId && out.get(r.callId)) || Array.from(out.values()).find((e) => vestaIdOfLoan(e.context.loan) === r.vestaId.toLowerCase() && e.at.slice(0, 10) === day);
    if (same) {
      same.request = r;
      same.by = by;
      continue;
    }
    const key = r.callId ?? r.key.split(":").pop()!;
    out.set(key, { id: `support-call-${key}`, context: ctx, call: null, request: r, by, at: r.at });
  }
  return Array.from(out.values()).sort((a, b) => b.at.localeCompare(a.at));
}

/** The status email for a call, to the email already on the loan. */
export function callDraft(e: ExistingBorrowerCall): Draft {
  const { loan, vLoan, conditions } = e.context;
  const borrower = Array.isArray(vLoan.borrowers) ? (vLoan.borrowers as Record<string, unknown>[])[0] : undefined;
  const first = str(borrower?.firstName) ?? loan.name.split(" ")[0] ?? null;
  const email = str(borrower?.emailAddress);
  const asked = Boolean(e.request);
  const intro = asked
    ? "Thanks for calling HomeLoanAgents. Here's the status update you asked for."
    : "Thanks for calling HomeLoanAgents. Here's where your loan stands.";
  const body =
    `Hi${first ? ` ${first}` : ""},\n\n${intro}\n\n${statusUpdateCore(loan, vLoan, conditions)}\n\n` +
    "Anytime you'd like an update, email support@homeloanagents.com and we'll reply with where your loan is.\n\n" +
    SIGN_OFF;
  const summary = str(e.call?.summary) ?? str(e.call?.transcript);
  const text = [asked ? "Asked for a status email on the call." : null, summary].filter(Boolean).join(" ") || "Called the HomeLoanAgents line.";
  return {
    id: e.id,
    loanId: loan.id,
    taskType: "Support reply",
    bot: "Concierge",
    channel: "Email",
    reviewer: loan.owner,
    to: email,
    subject: "Your loan status",
    body,
    ...(email ? monitor(body) : { monitor: "blocked" as const, note: "No borrower email in Vesta, so this can't be sent." }),
    inbound: {
      channel: "Phone call",
      from: e.call?.name?.trim() || e.call?.phone || e.request?.phone || loan.name,
      at: e.at,
      text,
      match: e.by,
    },
  };
}

/** Status-email drafts for calls from existing borrowers in the last 7 days. */
export async function loadCallDrafts(env: VestaEnv, contexts: LoanContext[], hidden: Set<string>): Promise<Draft[]> {
  const [calls, requests] = await Promise.all([loadRecentCalls(), loadVoiceRequests(env)]);
  return existingBorrowerCalls(calls, requests, contexts)
    .filter((e) => !hidden.has(e.id))
    .map(callDraft);
}

/** Which calls (call_leads ids) are from borrowers with an existing loan, and which loan. */
export function callsOnExistingLoans(calls: CallLeadRow[], candidates: CallerCandidate[]): Map<string, { vestaId: string; by: string }> {
  const out = new Map<string, { vestaId: string; by: string }>();
  for (const c of calls) {
    const m = matchCallToLoan(c, candidates);
    if (m) out.set(c.id, { vestaId: m.candidate.vestaId, by: m.by });
  }
  return out;
}
