/**
 * Loan task checklists for pages and the scheduled sweep: reads Vesta facts, lays what people
 * confirmed on top, computes the checklist, and saves it when Supabase has the task tables.
 */

import type { Loan } from "../types";
import { getJson } from "../vesta/loan";
import { buildChecklist, CLEARED, type Checklist, type ChecklistSummary, type ComputedTask, type TaskSettings } from "./engine";
import { applyOverrides, factsFromPipeline, factsFromVestaLoan, type LoanFacts } from "./facts";
import { loadLoanTaskState, loadManyLoanStates, loadSettings, saveChecklist, saveOverrides, tasksDb, type DbState, type LoanTaskState } from "./store";

export type LoanChecklist = {
  checklist: Checklist;
  state: LoanTaskState;
  vestaFacts: LoanFacts;
  settings: TaskSettings;
  db: DbState;
  saveError: string | null;
};

/** Full checklist for one loan from its Vesta record. Saves it (and logs changes) when it can. */
export async function checklistForLoan(loan: Loan, vLoan: Record<string, unknown> | null, opts: { env: string; actor?: string; save?: boolean } = { env: "beta" }): Promise<LoanChecklist> {
  const [settings, state, db] = await Promise.all([loadSettings(), loadLoanTaskState(loan.id), tasksDb()]);
  const vestaFacts = vLoan && Object.keys(vLoan).length ? factsFromVestaLoan(vLoan) : factsFromPipeline(loan.taskFacts ?? {});
  // A purchase whose closing date moved needs a signed contract amendment (CN-06), and the agents should hear about it.
  const before = state.facts?.dates.closing_date;
  const after = applyOverrides(vestaFacts, state.overrides).dates.closing_date;
  if (db.ok && before && after && before !== after && (state.overrides.loanType ?? vestaFacts.loanType) === "purchase" && state.overrides.flags?.contract_amendment_needed === undefined) {
    state.overrides = { ...state.overrides, flags: { ...(state.overrides.flags ?? {}), contract_amendment_needed: true }, by: { ...(state.overrides.by ?? {}), "flag:contract_amendment_needed": "system" } };
    await saveOverrides(loan.id, state.overrides, { actor: "system", detail: { key: "flag:contract_amendment_needed", value: true, why: `Closing moved from ${before} to ${after}` } }).catch(() => undefined);
  }
  const facts = applyOverrides(vestaFacts, state.overrides);
  const checklist = buildChecklist(facts, state.rows, settings);
  let saveError: string | null = null;
  if (db.ok && opts.save !== false) {
    saveError = await saveChecklist({ loanRef: loan.id, env: opts.env, borrowerName: loan.name, vestaFacts, checklist, previous: state, actor: opts.actor ?? "system" }).catch((e: Error) => e.message);
  }
  return { checklist, state, vestaFacts, settings, db, saveError };
}

export type PipelineTaskInfo = { summary: ChecklistSummary; tasks: ComputedTask[]; facts: LoanFacts };

/**
 * Quick checklists for every Vesta loan in the pipeline, from the pipeline view's columns plus
 * what's saved. No extra Vesta calls, so the Loans page stays fast. Tasks proven by fields the
 * pipeline view lacks show as open until the loan page or the sweep reads the full loan.
 */
export async function pipelineChecklists(loans: Loan[]): Promise<{ byLoan: Map<string, PipelineTaskInfo>; settings: TaskSettings; db: DbState }> {
  const vesta = loans.filter((l) => l.source === "vesta");
  const [settings, saved, db] = await Promise.all([loadSettings(), loadManyLoanStates(vesta.map((l) => l.id)).catch(() => new Map()), tasksDb()]);
  const byLoan = new Map<string, PipelineTaskInfo>();
  for (const l of vesta) {
    const s = saved.get(l.id);
    const facts = applyOverrides(mergeFacts(s?.facts ?? null, factsFromPipeline(l.taskFacts ?? {})), s?.overrides);
    const c = buildChecklist(facts, s?.rows ?? [], settings);
    byLoan.set(l.id, { summary: c.summary, tasks: c.tasks, facts: c.facts });
  }
  return { byLoan, settings, db };
}

/** The full Vesta facts saved by the loan page or the sweep, refreshed with any newer pipeline values. */
function mergeFacts(saved: LoanFacts | null, pipe: LoanFacts): LoanFacts {
  if (!saved) return pipe;
  const out: LoanFacts = { ...saved, dates: { ...saved.dates }, projected: { ...saved.projected }, from: { ...saved.from } };
  out.loanType = saved.loanType ?? pipe.loanType;
  out.state = saved.state ?? pipe.state;
  out.occupancy = saved.occupancy ?? pipe.occupancy;
  for (const [k, v] of Object.entries(pipe.dates) as [keyof LoanFacts["dates"], string][]) {
    out.dates[k] = v;
    out.projected[k] = pipe.projected[k] ?? false;
  }
  return out;
}

export type QueueItem = { loan: Loan; x: ComputedTask };

/** Open tasks across loans, for the queues. */
export function openItems(loans: Loan[], byLoan: Map<string, PipelineTaskInfo>): QueueItem[] {
  const out: QueueItem[] = [];
  for (const l of loans) {
    const info = byLoan.get(l.id);
    if (!info) continue;
    for (const x of info.tasks) if (!CLEARED.includes(x.status)) out.push({ loan: l, x });
  }
  return out;
}

/** Fetches a Vesta loan for the sweep (one call). */
export async function fetchVestaLoan(vestaId: string): Promise<Record<string, unknown> | null> {
  const v = await getJson(`/loans/${encodeURIComponent(vestaId)}`);
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}
