"use server";

import { cookies } from "next/headers";
import { SESSION_COOKIE, verifySessionValue } from "@/lib/session";
import { monitor, writeDraft, type Draft } from "@/lib/drafts";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { missingTable, supabaseConfigured } from "@/lib/reviews";
import { currentVestaEnv } from "@/lib/vesta/config";
import type { ReviewOutcome } from "@/components/Workspace";
import { deliver, sendBlocker } from "@/lib/send";
import { recordNudges } from "@/lib/tasks/store";
import { levelOf, loadLadder, msgKey, stepBack } from "@/lib/autonomy";

export type ReviewResult = { ok: true; saved: boolean; sent?: boolean; note?: string } | { ok: false; error: string };

/**
 * Records a person's decision on a draft. The reviewer is the signed-in person, and the
 * Compliance monitor runs again on the text as approved, so an edit can't slip pricing past Mark.
 */
export type ReviewMode = "single" | "sample" | "batch";

export async function submitReview(draft: Draft, outcome: ReviewOutcome, finalBody: string, reason?: string, opts: { mode?: ReviewMode; category?: string } = {}): Promise<ReviewResult> {
  const session = await verifySessionValue((await cookies()).get(SESSION_COOKIE)?.value);
  if (!session) return { ok: false, error: "Your session ended. Sign in again." };
  const reviewer = session.name;

  const text = finalBody.trim();
  if (outcome !== "rejected") {
    if (!text) return { ok: false, error: "The message is empty." };
    if (draft.monitor === "blocked") return { ok: false, error: draft.note ?? "This draft is blocked and can't be approved." };
    const check = monitor(`${draft.subject}\n${text}`);
    if ((check.monitor === "flagged" || draft.monitor === "flagged") && reviewer !== "Mark") {
      return { ok: false, error: "This mentions pricing or a payment, so only Mark can approve it." };
    }
  }

  if (!supabaseConfigured()) return { ok: true, saved: false };
  const env = await currentVestaEnv();
  const row = {
    id: draft.id,
    loan_ref: draft.loanId || null,
    vesta_env: env,
    task_type: draft.taskType,
    bot: draft.bot,
    channel: draft.channel === "Text" ? "sms" : "email",
    to_address: draft.to,
    subject: draft.subject || null,
    draft_body: draft.body,
    final_body: outcome === "rejected" ? null : text,
    monitor: draft.monitor,
    monitor_note: draft.note ?? null,
    outcome,
    reviewed_by: reviewer,
    reject_reason: outcome === "rejected" ? reason?.trim() || null : null,
    send_status: outcome === "rejected" ? "not_sending" : "held",
    // The copy address rides with the reply details, so a retried send keeps it.
    in_reply_to: draft.inbound || draft.cc ? { ...(draft.inbound ?? {}), ...(draft.cc ? { cc: draft.cc } : {}) } : null,
  };
  const db = getSupabaseAdmin();
  const { error } = await db.from("outbound_messages").insert(row);
  if (error) {
    if (error.code === "23505") return { ok: false, error: "Someone already reviewed this draft." };
    if (missingTable(error)) return { ok: true, saved: false };
    return { ok: false, error: `Couldn't save the review: ${error.message}` };
  }
  // How it was reviewed (migration 20261202020000_draft_queue.sql); ignored until it runs.
  if (opts.mode || opts.category) {
    await db.from("outbound_messages").update({ review_mode: opts.mode ?? "single", reject_category: outcome === "rejected" ? opts.category ?? null : null }).eq("id", draft.id).then(() => undefined, () => undefined);
  }
  // The ladder steps back on its own: a wrong spot-check sample, or any rejection.
  if ((opts.mode === "sample" && outcome !== "approved") || outcome === "rejected") {
    await stepBack(msgKey(draft.taskType), opts.mode === "sample" ? `A spot-check sample was ${outcome === "rejected" ? "wrong" : "edited"} (${reviewer})` : `A message was rejected (${reviewer}): ${opts.category ?? reason ?? "no reason"}`);
  }
  if (outcome === "rejected") return { ok: true, saved: true };

  // Send. Only a saved approval is ever sent, and only once: the row is claimed first.
  const blocker = sendBlocker(row.channel as "email" | "sms", draft.to, text, draft.cc);
  if (blocker) {
    await db.from("outbound_messages").update({ send_error: blocker, updated_at: new Date().toISOString() }).eq("id", draft.id);
    return { ok: true, saved: true, sent: false, note: `Saved, not sent. ${blocker}` };
  }
  const claim = await db.from("outbound_messages").update({ send_status: "sending", updated_at: new Date().toISOString() }).eq("id", draft.id).eq("send_status", "held").select("id");
  if (claim.error || !claim.data?.length) return { ok: true, saved: true, sent: false, note: "Saved. It's already being sent." };
  const out = await deliver({ id: draft.id, channel: row.channel as "email" | "sms", to: draft.to!, subject: row.subject, body: text, cc: draft.cc ?? null, inReplyTo: draft.inbound?.messageId ?? null });
  const now = new Date().toISOString();
  if (!out.ok) {
    await db.from("outbound_messages").update({ send_status: "failed", send_error: out.error, updated_at: now }).eq("id", draft.id);
    return { ok: true, saved: true, sent: false, note: `Saved, but sending failed: ${out.error}` };
  }
  await db.from("outbound_messages").update({ send_status: "sent", provider: out.provider, provider_message_id: out.providerId, sent_at: now, updated_at: now }).eq("id", draft.id);
  // The borrower follow-ups that rode in this message count as nudges on their tasks.
  if (draft.taskIds?.length && draft.loanId) await recordNudges(draft.loanId, draft.taskIds, `${draft.taskType} ${row.channel}`, reviewer).catch(() => undefined);
  return { ok: true, saved: true, sent: true };
}

/** Sends an approved message that wasn't sent (held while sending was off, blocked, or failed). */
export async function retrySend(id: string): Promise<ReviewResult> {
  const session = await verifySessionValue((await cookies()).get(SESSION_COOKIE)?.value);
  if (!session) return { ok: false, error: "Your session ended. Sign in again." };
  if (!supabaseConfigured()) return { ok: false, error: "Supabase isn't set up." };
  const db = getSupabaseAdmin();
  const { data, error } = await db
    .from("outbound_messages")
    .select("id, outcome, channel, to_address, subject, final_body, monitor, send_status, in_reply_to")
    .eq("id", id)
    .maybeSingle();
  if (error || !data) return { ok: false, error: error?.message ?? "Not found." };
  const row = data as { id: string; outcome: string; channel: "email" | "sms"; to_address: string | null; subject: string | null; final_body: string | null; monitor: string; send_status: string; in_reply_to: { messageId?: string; cc?: string } | null };
  if (row.outcome === "rejected" || !row.final_body) return { ok: false, error: "This draft was rejected." };
  if (row.send_status === "sent") return { ok: false, error: "Already sent." };
  if (row.send_status === "not_sending") return { ok: false, error: "This draft was rejected." };
  if ((row.monitor === "flagged" || monitor(`${row.subject ?? ""}\n${row.final_body}`).monitor === "flagged") && session.name !== "Mark") {
    return { ok: false, error: "This mentions pricing or a payment, so only Mark can send it." };
  }
  const blocker = sendBlocker(row.channel, row.to_address, row.final_body, row.in_reply_to?.cc);
  const now = () => new Date().toISOString();
  if (blocker) {
    await db.from("outbound_messages").update({ send_error: blocker, updated_at: now() }).eq("id", id);
    return { ok: true, saved: true, sent: false, note: `Not sent. ${blocker}` };
  }
  let claim = await db.from("outbound_messages").update({ send_status: "sending", updated_at: now() }).eq("id", id).in("send_status", ["held", "failed"]).select("id");
  if (!claim.error && !claim.data?.length) {
    // A send that crashed mid-way stays "sending"; after 2 minutes it can be tried again.
    const stale = new Date(Date.now() - 120000).toISOString();
    claim = await db.from("outbound_messages").update({ send_status: "sending", updated_at: now() }).eq("id", id).eq("send_status", "sending").lt("updated_at", stale).select("id");
  }
  if (claim.error || !claim.data?.length) return { ok: false, error: "It's already being sent." };
  const out = await deliver({ id, channel: row.channel, to: row.to_address!, subject: row.subject, body: row.final_body, cc: row.in_reply_to?.cc ?? null, inReplyTo: row.in_reply_to?.messageId ?? null });
  if (!out.ok) {
    await db.from("outbound_messages").update({ send_status: "failed", send_error: out.error, updated_at: now() }).eq("id", id);
    return { ok: true, saved: true, sent: false, note: `Sending failed: ${out.error}` };
  }
  await db.from("outbound_messages").update({ send_status: "sent", send_error: null, provider: out.provider, provider_message_id: out.providerId, sent_at: now(), updated_at: now() }).eq("id", id);
  return { ok: true, saved: true, sent: true };
}

/**
 * Has Grok write up to 5 drafts now, in parallel. A person asks for this from the review
 * page, so page loads never wait on Grok. Answers are cached, so asking again is instant.
 */
export async function writeWithGrokNow(drafts: Draft[]): Promise<{ ok: true; drafts: Draft[] } | { ok: false; error: string }> {
  const session = await verifySessionValue((await cookies()).get(SESSION_COOKIE)?.value);
  if (!session) return { ok: false, error: "Your session ended. Sign in again." };
  if (!Array.isArray(drafts) || drafts.length > 5) return { ok: false, error: "Ask for at most 5 drafts at a time." };
  return { ok: true, drafts: await Promise.all(drafts.map((d) => writeDraft(d))) };
}

export type BatchResult = { ok: true; approved: number; sent: number; notes: string[] } | { ok: false; error: string };

/**
 * Approves the rest of a batch after its spot-check sample. Refuses unless every sampled draft
 * was approved by a person first (a rejected sample sends the batch back to one-by-one review),
 * and only takes drafts that passed the Compliance monitor. Call it with up to 25 drafts at a time.
 */
export async function approveBatch(drafts: Draft[], sampleIds: string[]): Promise<BatchResult> {
  const session = await verifySessionValue((await cookies()).get(SESSION_COOKIE)?.value);
  if (!session) return { ok: false, error: "Your session ended. Sign in again." };
  if (!sampleIds.length) return { ok: false, error: "Check the sample first." };
  if (drafts.length > 25) return { ok: false, error: "Send at most 25 at a time." };
  const types = Array.from(new Set(drafts.map((d) => d.taskType)));
  const ladder = await loadLadder();
  const off = types.filter((t) => levelOf(ladder, msgKey(t)) !== "batch");
  if (off.length) return { ok: false, error: `${off.join(", ")} is on one-by-one review. Mark can move it up in Settings, Bots once its score qualifies.` };
  if (supabaseConfigured()) {
    const { data, error } = await getSupabaseAdmin().from("outbound_messages").select("id, outcome").in("id", sampleIds);
    if (error) return { ok: false, error: `Couldn't check the sample: ${error.message}` };
    const rows = (data ?? []) as { id: string; outcome: string }[];
    if (rows.some((r) => r.outcome !== "approved")) return { ok: false, error: "A sample was rejected or needed an edit, so this batch goes back to one-by-one review." };
    if (rows.length < sampleIds.length) return { ok: false, error: "Finish checking the sample first." };
  }
  const notes: string[] = [];
  let approved = 0;
  let sent = 0;
  const clean = drafts.filter((d) => d.monitor === "passed" && !sampleIds.includes(d.id));
  for (let i = 0; i < clean.length; i += 4) {
    const results = await Promise.all(clean.slice(i, i + 4).map((d) => submitReview(d, "approved", d.body, undefined, { mode: "batch" })));
    for (const r of results) {
      if (r.ok) {
        approved += 1;
        if (r.sent) sent += 1;
        if (r.note) notes.push(r.note);
      } else notes.push(r.error);
    }
  }
  return { ok: true, approved, sent, notes: Array.from(new Set(notes)).slice(0, 5) };
}

/**
 * Sends a message that was already approved again, as a new saved message (the original stays
 * as it was), to the same address or another one the person types. For testing that sending
 * works. Same checks as a first send: sending on, footer, SEND_ONLY_TO, pricing language to Mark.
 */
export async function resendMessage(id: string, toOverride?: string): Promise<ReviewResult> {
  const session = await verifySessionValue((await cookies()).get(SESSION_COOKIE)?.value);
  if (!session) return { ok: false, error: "Your session ended. Sign in again." };
  if (!supabaseConfigured()) return { ok: false, error: "Supabase isn't set up." };
  const db = getSupabaseAdmin();
  const { data, error } = await db.from("outbound_messages").select("*").eq("id", id).maybeSingle();
  if (error || !data) return { ok: false, error: error?.message ?? "Not found." };
  const row = data as Record<string, unknown> & { channel: "email" | "sms"; to_address: string | null; subject: string | null; final_body: string | null; outcome: string; monitor: string; in_reply_to: { messageId?: string; cc?: string } | null };
  if (row.outcome === "rejected" || !row.final_body) return { ok: false, error: "This message was rejected, so there's nothing to send again." };
  if ((row.monitor === "flagged" || monitor(`${row.subject ?? ""}\n${row.final_body}`).monitor === "flagged") && session.name !== "Mark") {
    return { ok: false, error: "This mentions pricing or a payment, so only Mark can send it." };
  }
  const to = (toOverride ?? "").trim() || row.to_address;
  if (to && row.channel === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return { ok: false, error: "That isn't an email address." };
  // A copy only goes along when it's the same recipient; a test send to another address goes alone.
  const cc = to === row.to_address ? row.in_reply_to?.cc ?? null : null;
  const blocker = sendBlocker(row.channel, to, row.final_body, cc);
  if (blocker) return { ok: false, error: `Not sent. ${blocker}` };
  const now = () => new Date().toISOString();
  const newId = `${id.split("~resend~")[0]}~resend~${Date.now()}`;
  const copy = {
    id: newId,
    loan_ref: row.loan_ref,
    vesta_env: row.vesta_env,
    task_type: row.task_type,
    bot: row.bot,
    channel: row.channel,
    to_address: to,
    subject: row.subject,
    draft_body: row.draft_body,
    final_body: row.final_body,
    monitor: row.monitor,
    monitor_note: `Resent by ${session.name} from ${id}`,
    outcome: row.outcome,
    reviewed_by: session.name,
    send_status: "sending",
    in_reply_to: cc ? { cc } : null,
  };
  const ins = await db.from("outbound_messages").insert(copy);
  if (ins.error) return { ok: false, error: `Couldn't save the resend: ${ins.error.message}` };
  const out = await deliver({ id: newId, channel: row.channel, to: to!, subject: row.subject, body: row.final_body, cc });
  if (!out.ok) {
    await db.from("outbound_messages").update({ send_status: "failed", send_error: out.error, updated_at: now() }).eq("id", newId);
    return { ok: false, error: `Sending failed: ${out.error}` };
  }
  await db.from("outbound_messages").update({ send_status: "sent", provider: out.provider, provider_message_id: out.providerId, sent_at: now(), updated_at: now() }).eq("id", newId);
  return { ok: true, saved: true, sent: true, note: `Sent again to ${to}.` };
}
