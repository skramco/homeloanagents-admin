/** Builds the loan page's Tasks tab props (server side). */

import type { Loan } from "../types";
import type { LoanTasksProps, StateCard } from "@/components/tasks/LoanTasks";
import { authorityLabel, DEVIATION_BY_CODE, STATE_BY_CODE } from "./map";
import { checklistForLoan } from "./service";
import { stageProgress } from "./stages";
import { vestaLoanUrl } from "./vesta-actions";
import { canRunStageTest, currentStageName, stageMoveOptions } from "./stage-move";
import { autoBlocker, loadAuto } from "./auto";
import { loadBotSettings } from "./store";
import { ALWAYS_TASKS, autoOn } from "./task-kinds";
import { NA_APPROVERS } from "./people";

export function stateCard(code: string | null): StateCard | null {
  if (!code) return null;
  const s = STATE_BY_CODE.get(code);
  const d = DEVIATION_BY_CODE.get(code);
  if (!s || !d) return null;
  return {
    code,
    name: s.name,
    authority: authorityLabel(code),
    taExpires: s.ta_expires_no_later_than,
    closingType: d.closing_type,
    fundingType: d.funding_type,
    securityInstrument: d.security_instrument,
    communityProperty: d.community_property,
    extra: d.extra_disclosures_or_tasks,
    taxes: d.taxes_and_fees_to_confirm,
    notVerified: d.not_verified,
  };
}

export async function loanTasksProps(loan: Loan, vLoan: Record<string, unknown> | null, env: string, actor: string): Promise<LoanTasksProps> {
  const [r, auto, bots] = await Promise.all([checklistForLoan(loan, vLoan, { env, actor }), loadAuto().catch(() => ({})), loadBotSettings().catch(() => new Map())]);
  const venv = env === "prod" ? "prod" : "beta";
  const c = r.checklist;
  // Live from Vesta first: the loan page reads Vesta anyway, and the saved copy can be 30 minutes old.
  const vestaStage = currentStageName(vLoan, loan.vestaStage);
  const sp = stageProgress(c.tasks, vestaStage);
  const vestaId = loan.source === "vesta" ? loan.id.replace(/^v-/, "") : null;
  return {
    loanRef: loan.id,
    tasks: c.tasks,
    keyDates: c.keyDates,
    alerts: c.alerts,
    toConfirm: c.toConfirm,
    summary: c.summary,
    facts: c.facts,
    stages: sp.stages,
    currentStage: sp.current,
    offPath: sp.offPath,
    vestaStageName: vestaStage,
    state: stateCard(c.facts.state),
    events: r.state.events,
    saved: r.db.ok && !r.saveError,
    savedWhy: r.db.ok ? r.saveError : r.db.why,
    vestaUrl: vestaLoanUrl(env, vestaId),
    stageOptions: vestaId ? stageMoveOptions(vLoan, vestaStage) : [],
    canTest: canRunStageTest(actor, env),
    always: ALWAYS_TASKS.filter((id) => autoOn(auto, env, id)),
    alwaysBlocked: Object.fromEntries(ALWAYS_TASKS.map((id) => [id, autoBlocker(id, bots, venv)])),
    canSetAlways: venv === "prod" ? actor === "Mark" : (NA_APPROVERS as string[]).includes(actor),
    isMark: actor === "Mark",
    viewer: actor,
    program: loan.program && loan.program !== "Not set" ? loan.program : null,
    env: venv,
  };
}
