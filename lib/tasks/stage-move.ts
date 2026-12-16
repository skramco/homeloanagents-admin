/**
 * Moving a loan to another Vesta stage from the admin.
 *
 * A person picks the stage on the loan page; the bot that owns that part of the process writes a
 * plan (PUT /loans/{id}/loan-stage, by stage name) and a person OKs it in Inbox, Bot plans, like
 * every other bot write to Vesta. Canceled, withdrawn and declined are never offered here: those
 * carry adverse-action duties and stay with people in Vesta.
 *
 * Plans for a stage move use the pseudo task id STAGE, so a loan has at most one open stage plan.
 */

import { NA_APPROVERS } from "./people";
import { matchStage, VESTA_STAGES } from "./stages";

export const STAGE_TEMPLATE = "STAGE";
export const STAGE_TASK_LABEL = "Move the loan to another Vesta stage";

/** Which bot moves a loan into each stage (by index in VESTA_STAGES). */
const BOT_BY_STAGE = ["intake_setup", "intake_setup", "conditions", "conditions", "closing", "closing", "funding", "post_close", "post_close"];

/** The bot that writes the plan to move a loan into this stage, or null when no bot may. */
export function stageMoveBot(stageName: string): string | null {
  const { index, offPath } = matchStage(stageName);
  if (offPath) return null;
  if (index >= 0) return BOT_BY_STAGE[index] ?? null;
  // Stages outside UFF's production path that BETA also has (Sold, Repurchased).
  return /sold|repurchas/i.test(stageName) ? "post_close" : null;
}

/**
 * The stages this loan can be moved to: the stage names Vesta lists on the loan (so the
 * names match exactly), minus the current one and the off-path ones, in process order.
 */
export function stageMoveOptions(vLoan: Record<string, unknown> | null, current: string | null): string[] {
  const listed = Array.isArray(vLoan?.loanStages) ? (vLoan!.loanStages as { templateName?: string }[]).map((s) => s.templateName ?? "").filter(Boolean) : [];
  const names = listed.length ? listed : VESTA_STAGES.map((s) => s.name);
  const order = (n: string) => {
    const i = matchStage(n).index;
    return i >= 0 ? i : 100;
  };
  const cur = (current ?? "").trim().toLowerCase();
  return [...new Set(names)].filter((n) => n.trim().toLowerCase() !== cur && stageMoveBot(n)).sort((a, b) => order(a) - order(b) || a.localeCompare(b));
}

/** The loan's current Vesta stage: live from the Vesta loan when we have it, else the saved copy. */
export function currentStageName(vLoan: Record<string, unknown> | null, saved: string | null | undefined): string | null {
  const live = typeof vLoan?.currentLoanStage === "string" ? (vLoan.currentLoanStage as string).trim() : "";
  return live || saved || null;
}

/** Who may use the BETA test shortcut that finishes a stage's tasks in one click: Mark or Lorinn, on BETA only. */
export function canRunStageTest(person: string | null | undefined, env: string): boolean {
  return Boolean(person && env === "beta" && (NA_APPROVERS as string[]).includes(person));
}

/**
 * Vesta role a stage needs a primary assignee in before a loan can move into it (UFF production
 * stages, Mark 2026-11-29; Vesta answers 400 otherwise). Keyed by stage name, lowercase.
 */
const STAGE_ROLE: Record<string, string> = { processing: "Processor", "quality control": "QC Reviewer", funding: "Post Closer" };

export function stageRole(stageName: string): string | null {
  return STAGE_ROLE[stageName.trim().toLowerCase()] ?? null;
}
