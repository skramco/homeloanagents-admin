/**
 * The 7 AM daily digest for staff: what needs a person, what's stuck, what's due in the next
 * five business days, and what got done yesterday. Internal only: it goes to DIGEST_TO and
 * never to a borrower or agent. Off unless DIGEST_TO is set.
 */

import { getSupabaseAdmin } from "./supabase/admin";
import { supabaseConfigured } from "./reviews";
import { loadOverview } from "./overview";
import { loadDecisions } from "./decisions";
import { loadReports } from "./reports";
import { loadLadder } from "./autonomy";
import { ageText } from "./aging";
import type { VestaEnv } from "./vesta/config";

export type Digest = { subject: string; text: string; to: string[]; blocked: string | null };

const ADMIN_URL = () => process.env.ADMIN_URL || process.env.URL || "https://admin.homeloanagents.com";

/** Who gets it: DIGEST_TO, limited to staff domains (DIGEST_DOMAINS, default homeloanagents.com and skramco.com). */
export function digestRecipients(): { to: string[]; dropped: string[] } {
  const domains = (process.env.DIGEST_DOMAINS || "homeloanagents.com,skramco.com").split(",").map((d) => d.trim().toLowerCase()).filter(Boolean);
  const all = (process.env.DIGEST_TO || "").split(",").map((x) => x.trim()).filter(Boolean);
  const ok = (a: string) => domains.some((d) => a.toLowerCase().endsWith(`@${d}`));
  return { to: all.filter(ok), dropped: all.filter((a) => !ok(a)) };
}

export async function buildDigest(env: VestaEnv): Promise<Digest> {
  const [ov, d, ladder] = await Promise.all([loadOverview(), loadDecisions({ drafts: false }), loadLadder()]);
  const reports = await loadReports(env, ov.targets.stages, 2);
  const active = Array.from(ov.aging.entries()).filter(([, a]) => a.active).map(([loanId, a]) => ({ ...a, loanId }));
  const needs = d.items.filter((i) => i.kind !== "batch");
  const past = needs.filter((i) => i.overSla);
  const oldest = needs.map((i) => i.at).filter((x): x is string => Boolean(x)).sort()[0] ?? null;
  const stuck = active.filter((a) => a.stuck);
  const names = new Map(ov.loans.map((l) => [l.id, l.name]));
  const yesterday = reports.days.at(-2);
  const since = Date.now() - 86400_000;
  const steppedBack = ladder.history.filter((h) => h.to === "single" && h.by === "Automatic" && new Date(h.at).getTime() > since);

  const byOwner = new Map<string, { n: number; late: number }>();
  for (const i of needs) {
    const o = byOwner.get(i.owner) ?? { n: 0, late: 0 };
    o.n += 1;
    if (i.overSla) o.late += 1;
    byOwner.set(i.owner, o);
  }

  const soon = active
    .flatMap((a) => {
      const n = names.get(a.loanId) ?? a.loanId;
      const out: { days: number; line: string }[] = [];
      if (a.lockDays !== null && a.lockDays >= 0 && a.lockDays <= 5) out.push({ days: a.lockDays, line: `${n}: lock expires in ${a.lockDays} business day${a.lockDays === 1 ? "" : "s"}` });
      if (a.closeDays !== null && a.closeDays >= 0 && a.closeDays <= 5) out.push({ days: a.closeDays, line: `${n}: closing in ${a.closeDays} business day${a.closeDays === 1 ? "" : "s"}` });
      if (a.lateHardGates > 0) out.push({ days: -1, line: `${n}: ${a.lateHardGates} hard gate${a.lateHardGates === 1 ? "" : "s"} late` });
      return out;
    })
    .sort((a, b) => a.days - b.days);

  const L: string[] = [];
  L.push(needs.length ? `${needs.length} thing${needs.length === 1 ? "" : "s"} need a person. ${past.length} past the ${d.slaHours}-hour SLA.${oldest ? ` The oldest has waited ${ageText(oldest)}.` : ""}` : "All clear: nothing late, stuck or waiting on a person.");
  L.push(`${active.length} active loans · ${stuck.length} stuck · ${soon.length} deadline${soon.length === 1 ? "" : "s"} in the next 5 business days.`);
  if (byOwner.size) {
    L.push("", "WAITING ON");
    for (const [who, o] of Array.from(byOwner.entries()).sort((a, b) => b[1].late - a[1].late || b[1].n - a[1].n)) L.push(`- ${who}: ${o.n}${o.late ? ` (${o.late} past SLA)` : ""}`);
  }
  if (past.length) {
    L.push("", "PAST SLA, OLDEST FIRST");
    for (const i of past.slice(0, 10)) L.push(`- ${i.loanName}: ${i.title}${i.at ? ` (waiting ${ageText(i.at)})` : ""} · ${i.owner}`);
    if (past.length > 10) L.push(`- and ${past.length - 10} more`);
  }
  if (stuck.length) {
    L.push("", "STUCK LOANS");
    for (const a of stuck.slice(0, 10)) L.push(`- ${names.get(a.loanId) ?? a.loanId}: ${a.stuckWhy ?? "over target"} · ${a.owner}`);
    if (stuck.length > 10) L.push(`- and ${stuck.length - 10} more`);
  }
  if (soon.length) {
    L.push("", "DUE IN THE NEXT 5 BUSINESS DAYS");
    for (const s of soon.slice(0, 12)) L.push(`- ${s.line}`);
    if (soon.length > 12) L.push(`- and ${soon.length - 12} more`);
  }
  if (yesterday) {
    L.push("", "YESTERDAY");
    L.push(`- ${yesterday.tasksDone} tasks done: ${yesterday.byBot} by bots, ${yesterday.byPerson} by people, ${yesterday.byVesta} seen in Vesta`);
    L.push(`- ${yesterday.reviewed} messages reviewed, ${yesterday.sent} sent, ${yesterday.rejected} rejected`);
  }
  if (steppedBack.length) {
    L.push("", "BOTS STEPPED BACK TO ONE-BY-ONE REVIEW");
    for (const h of steppedBack) L.push(`- ${h.key.replace(/^(msg|plan):/, "")}: ${h.why}`);
  }
  if (d.problems.length || reports.problems.length) L.push("", "PROBLEMS", ...[...d.problems, ...reports.problems].map((p) => `- ${p}`));
  L.push("", `Open the Command center: ${ADMIN_URL()}`);

  const { to, dropped } = digestRecipients();
  return {
    subject: `HLA daily: ${needs.length} need a person, ${past.length} past SLA, ${stuck.length} stuck`,
    text: L.join("\n"),
    to,
    blocked: !process.env.DIGEST_TO ? "DIGEST_TO isn't set, so the digest is off." : !to.length ? `No staff addresses in DIGEST_TO${dropped.length ? ` (left out: ${dropped.join(", ")})` : ""}.` : !process.env.RESEND_API_KEY || !process.env.RESEND_FROM ? "Resend isn't set up (RESEND_API_KEY, RESEND_FROM)." : null,
  };
}

/** Sends once per Pacific date. Returns what happened. */
export async function sendDigest(env: VestaEnv, opts: { force?: boolean } = {}): Promise<string> {
  const day = new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
  const db = supabaseConfigured() ? getSupabaseAdmin() : null;
  if (db && !opts.force) {
    const last = await db.from("task_settings").select("value").eq("key", "digest_last").maybeSingle();
    if ((last.data?.value as { day?: string } | null)?.day === day) return `Already sent for ${day}.`;
  }
  const g = await buildDigest(env);
  if (g.blocked) return g.blocked;
  const res = await fetch(`${process.env.RESEND_API_BASE || "https://api.resend.com"}/emails`, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json", "Idempotency-Key": `hla-digest-${env}-${day}` },
    body: JSON.stringify({ from: process.env.RESEND_FROM, to: g.to, subject: g.subject, text: g.text }),
    cache: "no-store",
  });
  if (!res.ok) return `Resend answered ${res.status}: ${(await res.text()).slice(0, 200)}`;
  if (db) await db.from("task_settings").upsert({ key: "digest_last", value: { day, to: g.to.length }, updated_by: "digest", updated_at: new Date().toISOString() });
  return `Sent to ${g.to.length} for ${day}.`;
}
