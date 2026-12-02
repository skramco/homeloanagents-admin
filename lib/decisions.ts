/**
 * Everything waiting on a person, in one list: borrower questions, message batches, bot plans,
 * sign-offs, facts to confirm, escalations, stuck loans and failed sends. Each item has an age,
 * an owner and whether it is past its SLA, so the Command center and Decisions page can sort
 * the oldest to the top.
 */

import { loadLoans } from "./data";
import { buildDrafts, type Draft } from "./drafts";
import { loadOverview } from "./overview";
import { hoursSince } from "./aging";
import { loadActivity, loadSavedReviews } from "./reviews";
import { loadSupportInbox } from "./support/inbox";
import { canApprove, loadPlans, type BotPlan } from "./tasks/plans";
import { BOT_BY_ID, TEMPLATE_BY_ID } from "./tasks/map";
import { ROLE_PEOPLE } from "./tasks/people";
import { CLEARED, type ComputedTask } from "./tasks/engine";
import { levelOf, loadLadder, msgKey } from "./autonomy";

export type DecisionKind = "question" | "batch" | "plan" | "signoff" | "fact" | "person" | "escalation" | "stuck" | "failed_send";

export const KIND_LABEL: Record<DecisionKind, string> = {
  question: "Borrower question",
  batch: "Message batch",
  plan: "Bot plan",
  signoff: "Sign-off",
  fact: "Fact to confirm",
  person: "Needs a person",
  escalation: "Escalation",
  stuck: "Stuck loan",
  failed_send: "Didn't send",
};

export type DecisionItem = {
  id: string;
  kind: DecisionKind;
  loanId: string | null;
  loanName: string;
  title: string;
  detail: string | null;
  /** When it started waiting. Null when unknown (counts as fresh). */
  at: string | null;
  /** Who it is for: a person's name, or a short role label. */
  owner: string;
  /** Everyone who may act on it. */
  people: string[];
  href: string;
  action: string;
  overSla: boolean;
  hardGate: boolean;
  markOnly: boolean;
  /** For a batch: how many messages it holds. */
  count?: number;
};

export type Decisions = {
  items: DecisionItem[];
  drafts: { outbound: Draft[]; questions: Draft[] };
  plans: BotPlan[];
  problems: string[];
  slaHours: number;
};

const ADMINS = ["Mark", "Lorinn"];
const peopleFor = (role: string | null | undefined): string[] => (role ? (ROLE_PEOPLE[role.split("_or_")[0]] as string[] | undefined) ?? [] : []);

function taskItem(loanId: string, loanName: string, owner: string, x: ComputedTask, slaHours: number): DecisionItem | null {
  const escalated = Boolean(x.nudge?.escalate);
  if (x.status !== "needs_human" && !escalated) return null;
  const kind: DecisionKind = escalated ? "escalation" : x.confirm.length ? "fact" : x.needsSignoff && !x.signedOff ? "signoff" : "person";
  const mlo = escalated || x.t.human_role === "mlo";
  const people = mlo ? ["Mark"] : Array.from(new Set([owner, ...peopleFor(x.t.human_role)]));
  const at = x.row.status_since ?? x.row.last_nudge_at ?? null;
  const h = hoursSince(at);
  return {
    id: `task:${loanId}:${x.t.id}`,
    kind,
    loanId,
    loanName,
    title: kind === "fact" ? `Confirm: ${x.confirm.slice(0, 2).join(", ")}` : x.t.task,
    detail: escalated ? `Escalated: ${x.nudge?.why ?? ""}` : x.note,
    at,
    owner: mlo ? "Mark" : owner,
    people,
    href: `/loans/${loanId}#task-${x.t.id}`,
    action: kind === "signoff" ? "Sign off" : kind === "fact" ? "Confirm" : "Open",
    overSla: (h !== null && h > slaHours) || x.late,
    hardGate: x.t.hard_gate,
    markOnly: mlo,
  };
}

export async function loadDecisions(opts: { drafts?: boolean } = {}): Promise<Decisions> {
  const ov = await loadOverview();
  const { loans } = await loadLoans();
  const slaHours = ov.targets.decisionHours;
  const names = new Map(loans.map((l) => [l.id, l.name]));
  const items: DecisionItem[] = [];
  const problems: string[] = [];

  // Tasks that need a person, and stuck loans.
  for (const l of loans) {
    const info = ov.byLoan.get(l.id);
    const a = ov.aging.get(l.id);
    if (!info || !a?.active) continue;
    for (const x of info.tasks) {
      if (CLEARED.includes(x.status)) continue;
      const it = taskItem(l.id, l.name, a.owner, x, slaHours);
      if (it) items.push(it);
    }
    if (a.stuck) {
      items.push({
        id: `stuck:${l.id}`,
        kind: "stuck",
        loanId: l.id,
        loanName: l.name,
        title: a.stuckWhy ?? "Over target",
        detail: a.waiting.who !== "Nothing" ? `Waiting on ${a.waiting.who.toLowerCase()}: ${a.waiting.what}` : null,
        at: a.stageOver ? a.enteredAt : a.waiting.since,
        owner: a.owner,
        people: [a.owner],
        href: `/loans/${l.id}`,
        action: "Open loan",
        overSla: true,
        hardGate: false,
        markOnly: false,
      });
    }
  }

  // Bot plans waiting for an OK.
  const plans = await loadPlans({ open: true, limit: 200 }).catch(() => ({ available: false, plans: [] as BotPlan[] }));
  for (const p of plans.plans) {
    const people = [...ADMINS, "Processor 1", "Processor 2"].filter((who) => canApprove(who, p));
    const h = hoursSince(p.proposed_at);
    items.push({
      id: `plan:${p.id}`,
      kind: "plan",
      loanId: p.loan_ref,
      loanName: names.get(p.loan_ref) ?? p.loan_ref,
      title: p.summary,
      detail: `${BOT_BY_ID.get(p.bot)?.name ?? p.bot} · ${TEMPLATE_BY_ID.get(p.template_id)?.task ?? p.template_id}`,
      at: p.proposed_at,
      owner: people.includes(ov.aging.get(p.loan_ref)?.owner ?? "") ? ov.aging.get(p.loan_ref)!.owner : people[0] ?? "Mark",
      people,
      href: `/decisions?kind=plan#plan-${p.id}`,
      action: "Review plan",
      overSla: h !== null && h > slaHours,
      hardGate: Boolean(TEMPLATE_BY_ID.get(p.template_id)?.hard_gate),
      markOnly: p.vesta_env === "prod",
    });
  }

  // Messages: borrower questions one by one, outbound drafts as batches.
  let outbound: Draft[] = [];
  let questions: Draft[] = [];
  if (opts.drafts !== false) {
    const [out, support] = await Promise.all([buildDrafts(loans).catch(() => ({ drafts: [] as Draft[], errors: ["Drafts couldn't be built"] })), loadSupportInbox(loans).catch(() => null)]);
    const all = [...out.drafts, ...(support?.drafts ?? [])];
    const saved = await loadSavedReviews(all.map((d) => d.id));
    const open = (ds: Draft[]) => ds.filter((d) => !saved.reviewed[d.id]);
    outbound = open(out.drafts);
    questions = open(support?.drafts ?? []);
    if (out.errors?.length) problems.push(`Some drafts couldn't be built: ${out.errors.slice(0, 2).join(" · ")}`);
    for (const s of support?.sources ?? []) if (s.error) problems.push(`${s.name}: ${s.error}`);
    for (const d of questions) {
      const h = hoursSince(d.inbound?.at);
      const owner = d.monitor === "flagged" ? "Mark" : ov.aging.get(d.loanId)?.owner ?? d.reviewer;
      items.push({
        id: `draft:${d.id}`,
        kind: "question",
        loanId: d.loanId || null,
        loanName: d.loanId ? names.get(d.loanId) ?? "Loan" : "No matching loan",
        title: d.inbound ? `“${d.inbound.text.slice(0, 120)}${d.inbound.text.length > 120 ? "…" : ""}”` : d.subject,
        detail: d.inbound ? `${d.inbound.channel} from ${d.inbound.from}` : null,
        at: d.inbound?.at ?? null,
        owner,
        people: d.monitor === "flagged" ? ["Mark"] : [owner, d.reviewer],
        href: "/inbox?tab=questions",
        action: "Answer",
        overSla: h !== null && h > Math.min(slaHours, 4),
        hardGate: false,
        markOnly: d.monitor === "flagged",
      });
    }
    const ladder = await loadLadder().catch(() => null);
    const byType = new Map<string, Draft[]>();
    for (const d of outbound) byType.set(d.taskType, [...(byType.get(d.taskType) ?? []), d]);
    for (const [type, ds] of byType) {
      const flagged = ds.filter((d) => d.monitor !== "passed").length;
      const batchOn = ladder ? levelOf(ladder, msgKey(type)) === "batch" : false;
      items.push({
        id: `batch:${type}`,
        kind: "batch",
        loanId: null,
        loanName: `${ds.length} ${type.toLowerCase()}${ds.length === 1 ? "" : "s"}`,
        title: batchOn ? `${ds.length - flagged} passed compliance${flagged ? `, ${flagged} need one-by-one review` : ""}` : "On one-by-one review: read each before it goes out",
        detail: null,
        at: null,
        owner: "Processor 2",
        people: ["Processor 1", "Processor 2", ...ADMINS],
        href: batchOn ? `/decisions?kind=batch&type=${encodeURIComponent(type)}` : "/inbox?tab=send",
        action: batchOn ? "Start batch" : "Review one by one",
        overSla: false,
        hardGate: false,
        markOnly: false,
        count: ds.length,
      });
    }
  }

  // Sends that failed.
  const activity = await loadActivity().catch(() => null);
  for (const p of activity?.problems ?? []) {
    items.push({
      id: `failed:${p.id}`,
      kind: "failed_send",
      loanId: null,
      loanName: p.to_address ?? "Message",
      title: `${p.task_type} didn't go out`,
      detail: p.send_error,
      at: p.reviewed_at,
      owner: p.reviewed_by,
      people: [p.reviewed_by, ...ADMINS],
      href: "/inbox?tab=sent",
      action: "Retry",
      overSla: true,
      hardGate: false,
      markOnly: false,
    });
  }

  items.sort((a, b) => Number(b.overSla) - Number(a.overSla) || Number(b.hardGate) - Number(a.hardGate) || (a.at ?? "9").localeCompare(b.at ?? "9"));
  return { items, drafts: { outbound, questions }, plans: plans.plans, problems, slaHours };
}

/** Whether an item is this person's to act on. */
export const isMine = (it: DecisionItem, person: string) => it.owner === person || (person === "Mark" && it.markOnly);
