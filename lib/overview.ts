/**
 * One load of the whole pipeline for the overview pages: loans, their task checklists, how long
 * each has sat, and the targets. Cached per request so the layout and the page share it.
 */

import { cache } from "react";
import { loadLoans } from "./data";
import { loanAging, type LoanAging } from "./aging";
import { loadTracking, vestaIdOf } from "./tracking";
import { pipelineChecklists, type PipelineTaskInfo } from "./tasks/service";
import { loadTargets, type Targets } from "./tasks/targets";
import type { DbState } from "./tasks/store";
import type { Loan } from "./types";

export type Overview = {
  loans: Loan[];
  byLoan: Map<string, PipelineTaskInfo>;
  aging: Map<string, LoanAging>;
  targets: Targets;
  tracking: { available: boolean; why: string | null };
  db: DbState;
};

export const loadOverview = cache(async (): Promise<Overview> => {
  const { loans, vesta } = await loadLoans();
  const [{ byLoan, db }, targets, tracking] = await Promise.all([pipelineChecklists(loans), loadTargets(), loadTracking(vesta.env)]);
  const aging = new Map<string, LoanAging>();
  for (const l of loans) {
    if (l.source !== "vesta") continue;
    const id = vestaIdOf(l);
    aging.set(l.id, loanAging(l, byLoan.get(l.id), id ? tracking.byVestaId.get(id) : undefined, targets));
  }
  return { loans, byLoan, aging, targets, tracking: { available: tracking.available, why: tracking.why }, db };
});
