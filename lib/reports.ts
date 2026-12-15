/**
 * Numbers for the Reports page and the daily digest: how long loans sit in each stage, how long
 * decisions wait, how much work got done each day and by whom, and how often borrowers reply
 * confused. Everything reads Supabase; nothing calls Vesta or Grok.
 */

import { getSupabaseAdmin } from "./supabase/admin";
import { supabaseConfigured } from "./reviews";
import { businessDaysBetween } from "./tasks/calendar";
import { confusionOf } from "./confusion";
import type { VestaEnv } from "./vesta/config";

export type StageStat = { stage: string; count: number; median: number | null; p90: number | null; target: number | null; over: number; estimated: number };
export type DayStat = { day: string; tasksDone: number; byBot: number; byPerson: number; byVesta: number; reviewed: number; sent: number; rejected: number };
export type WaitStat = { label: string; count: number; medianHours: number | null; p90Hours: number | null };
export type ConfusionStat = { taskType: string; replies: number; confused: number; labels: Record<string, number>; examples: { loanRef: string | null; text: string; label: string; at: string }[] };

export type Reports = {
  available: boolean;
  problems: string[];
  stages: StageStat[];
  days: DayStat[];
  waits: WaitStat[];
  confusion: ConfusionStat[];
};

const q = (xs: number[], p: number) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))];
};
const ptDay = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
const hoursBetween = (a: string, b: string) => (new Date(b).getTime() - new Date(a).getTime()) / 3600_000;

export async function loadReports(env: VestaEnv, stageTargets: Record<string, number>, days = 14): Promise<Reports> {
  const empty: Reports = { available: false, problems: [], stages: [], days: [], waits: [], confusion: [] };
  if (!supabaseConfigured()) return { ...empty, problems: ["Supabase isn't set up."] };
  const db = getSupabaseAdmin();
  const problems: string[] = [];
  const since90 = new Date(Date.now() - 90 * 86400_000).toISOString();
  const sinceDays = new Date(Date.now() - days * 86400_000).toISOString();

  const [hist, events, msgs, plans] = await Promise.all([
    db.from("loan_stage_history").select("stage, entered_at, estimated, left_at").eq("vesta_env", env).gte("left_at", since90).limit(5000),
    db.from("loan_task_events").select("actor, detail, at").eq("kind", "status").eq("detail->>to", "done").gte("at", sinceDays).limit(10000),
    db.from("outbound_messages").select("loan_ref, task_type, outcome, reviewed_at, send_status, sent_at, in_reply_to").gte("reviewed_at", new Date(Date.now() - 30 * 86400_000).toISOString()).order("reviewed_at", { ascending: false }).limit(5000),
    db.from("bot_plans").select("proposed_at, decided_at, status").gte("proposed_at", new Date(Date.now() - 30 * 86400_000).toISOString()).not("decided_at", "is", null).limit(5000),
  ]);

  // Days per stage, from stages loans have left in the last 90 days.
  const stages: StageStat[] = [];
  if (hist.error) problems.push("Days per stage need the migration 20261202010000_loan_tracking.sql.");
  else {
    const by = new Map<string, { d: number[]; est: number }>();
    for (const h of (hist.data ?? []) as { stage: string; entered_at: string; estimated: boolean; left_at: string }[]) {
      const e = by.get(h.stage) ?? { d: [], est: 0 };
      e.d.push(businessDaysBetween(h.entered_at.slice(0, 10), h.left_at.slice(0, 10), "business_general"));
      if (h.estimated) e.est += 1;
      by.set(h.stage, e);
    }
    for (const stage of Object.keys(stageTargets)) {
      const e = by.get(stage);
      const target = stageTargets[stage] ?? null;
      stages.push({ stage, count: e?.d.length ?? 0, median: e ? q(e.d, 0.5) : null, p90: e ? q(e.d, 0.9) : null, target, over: e && target !== null ? e.d.filter((x) => x > target).length : 0, estimated: e?.est ?? 0 });
    }
  }

  // Work per day.
  const dayMap = new Map<string, DayStat>();
  for (let i = days - 1; i >= 0; i--) {
    const d = ptDay(new Date(Date.now() - i * 86400_000).toISOString());
    dayMap.set(d, { day: d, tasksDone: 0, byBot: 0, byPerson: 0, byVesta: 0, reviewed: 0, sent: 0, rejected: 0 });
  }
  if (events.error) problems.push(`Task history: ${events.error.message}`);
  for (const e of (events.data ?? []) as { actor: string; detail: { done_by?: string }; at: string }[]) {
    const s = dayMap.get(ptDay(e.at));
    if (!s) continue;
    s.tasksDone += 1;
    if (e.actor.startsWith("bot:") || e.detail?.done_by === "bot") s.byBot += 1;
    else if (["system", "sweep", "vesta", "webhook"].some((x) => e.actor.startsWith(x))) s.byVesta += 1;
    else s.byPerson += 1;
  }

  type Msg = { loan_ref: string | null; task_type: string; outcome: string; reviewed_at: string; send_status: string; sent_at: string | null; in_reply_to: { at?: string; text?: string } | null };
  const msgRows = (msgs.data ?? []) as Msg[];
  if (msgs.error) problems.push(`Messages: ${msgs.error.message}`);
  for (const m of msgRows) {
    const s = dayMap.get(ptDay(m.reviewed_at));
    if (!s) continue;
    s.reviewed += 1;
    if (m.send_status === "sent") s.sent += 1;
    if (m.outcome === "rejected") s.rejected += 1;
  }

  // How long decisions waited.
  const answerWaits = msgRows.filter((m) => m.in_reply_to?.at).map((m) => hoursBetween(m.in_reply_to!.at!, m.reviewed_at)).filter((h) => h >= 0);
  const planWaits = ((plans.data ?? []) as { proposed_at: string; decided_at: string }[]).map((p) => hoursBetween(p.proposed_at, p.decided_at)).filter((h) => h >= 0);
  const waits: WaitStat[] = [
    { label: "Borrower question to answer approved", count: answerWaits.length, medianHours: q(answerWaits, 0.5), p90Hours: q(answerWaits, 0.9) },
    { label: "Bot plan to a person's OK or no", count: planWaits.length, medianHours: q(planWaits, 0.5), p90Hours: q(planWaits, 0.9) },
  ];

  // Borrower replies that read as confused, credited to the last message we sent that loan before it.
  const sentByLoan = new Map<string, Msg[]>();
  for (const m of msgRows) if (m.loan_ref && m.send_status === "sent" && !m.in_reply_to?.text) sentByLoan.set(m.loan_ref, [...(sentByLoan.get(m.loan_ref) ?? []), m]);
  const conf = new Map<string, ConfusionStat>();
  for (const m of msgRows) {
    if (!m.in_reply_to?.text || !m.loan_ref) continue;
    const at = m.in_reply_to.at ?? m.reviewed_at;
    const before = (sentByLoan.get(m.loan_ref) ?? []).find((x) => (x.sent_at ?? x.reviewed_at) < at);
    if (!before) continue;
    const c = conf.get(before.task_type) ?? { taskType: before.task_type, replies: 0, confused: 0, labels: {}, examples: [] };
    c.replies += 1;
    const label = confusionOf(m.in_reply_to.text);
    if (label) {
      c.confused += 1;
      c.labels[label] = (c.labels[label] ?? 0) + 1;
      if (c.examples.length < 3) c.examples.push({ loanRef: m.loan_ref, text: m.in_reply_to.text.slice(0, 160), label, at });
    }
    conf.set(before.task_type, c);
  }

  return { available: true, problems, stages, days: Array.from(dayMap.values()), waits, confusion: Array.from(conf.values()).sort((a, b) => b.confused - a.confused) };
}
