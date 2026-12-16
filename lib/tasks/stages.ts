/**
 * UFF's production Vesta loan stages (from Mark, 2026-11-29) and which task phases belong to
 * each, so the admin can show where a loan is in Vesta and what must be finished before it
 * moves on.
 */

import { CLEARED, type ComputedTask } from "./engine";

export type VestaStage = { name: string; phases: string[]; who?: string };

export const VESTA_STAGES: VestaStage[] = [
  { name: "Origination", phases: ["Setup", "Disclosures"] },
  { name: "Processing", phases: ["Processing"], who: "Processor" },
  { name: "Setup", phases: ["Underwriting"] },
  { name: "Underwriting", phases: ["Underwriting", "Conditions"] },
  { name: "Quality Control", phases: ["Clear to close"], who: "QC Reviewer" },
  { name: "Docs", phases: ["Closing"] },
  { name: "Funding", phases: ["Funding"], who: "Post Closer" },
  { name: "Post Closing", phases: ["Post-close"] },
  { name: "Shipped", phases: [] },
];

export const OFF_PATH_STAGES = ["Canceled/Withdrawn", "Declined"];

/** Finds the production stage a Vesta stage name refers to (BETA names may differ slightly). */
export function matchStage(name: string | null | undefined): { index: number; offPath: string | null } {
  const s = (name ?? "").toLowerCase().trim();
  if (!s) return { index: -1, offPath: null };
  if (/cancel|withdr/.test(s)) return { index: -1, offPath: "Canceled/Withdrawn" };
  if (/declin|denied/.test(s)) return { index: -1, offPath: "Declined" };
  const exact = VESTA_STAGES.findIndex((v) => v.name.toLowerCase() === s);
  if (exact >= 0) return { index: exact, offPath: null };
  if (/ship/.test(s)) return { index: 8, offPath: null };
  if (/post/.test(s)) return { index: 7, offPath: null };
  if (/fund/.test(s)) return { index: 6, offPath: null };
  if (/doc|clos/.test(s)) return { index: 5, offPath: null };
  if (/qc|quality/.test(s)) return { index: 4, offPath: null };
  if (/underwrit|condition|approv/.test(s)) return { index: 3, offPath: null };
  if (/setup|set up|submit/.test(s)) return { index: 2, offPath: null };
  if (/process/.test(s)) return { index: 1, offPath: null };
  if (/orig|lead|app|prospect|pre/.test(s)) return { index: 0, offPath: null };
  return { index: -1, offPath: null };
}

/** Each task phase counts toward the first stage that lists it: phase → index in VESTA_STAGES. */
export function phaseOwner(): Map<string, number> {
  const owner = new Map<string, number>();
  VESTA_STAGES.forEach((v, i) => v.phases.forEach((p) => owner.has(p) || owner.set(p, i)));
  return owner;
}

export type StageProgress = {
  stage: VestaStage;
  total: number;
  done: number;
  late: number;
  openHardGates: number;
  state: "done" | "current" | "ahead" | "behind" | "upcoming";
};

/**
 * Task progress for each Vesta stage. "behind" means the loan has moved past this stage in
 * Vesta while some of its hard gates are still open.
 */
export function stageProgress(tasks: ComputedTask[], vestaStageName: string | null | undefined): { stages: StageProgress[]; current: number; offPath: string | null } {
  const { index: current, offPath } = matchStage(vestaStageName);
  const live = tasks.filter((x) => x.status !== "not_applicable");
  const owner = phaseOwner();
  const stages = VESTA_STAGES.map((stage, i): StageProgress => {
    const mine = live.filter((x) => owner.get(x.t.phase) === i);
    const open = mine.filter((x) => !CLEARED.includes(x.status));
    const openHardGates = open.filter((x) => x.t.hard_gate).length;
    let state: StageProgress["state"] = "upcoming";
    if (current >= 0 && i < current) state = openHardGates ? "behind" : "done";
    else if (i === current) state = "current";
    else if (mine.length && !open.length) state = "ahead";
    return { stage, total: mine.length, done: mine.length - open.length, late: open.filter((x) => x.late).length, openHardGates, state };
  });
  return { stages, current, offPath };
}

/** A Vesta loan still being worked: on the path and not yet Shipped (Funding and Post Closing count). */
export function activeLoan(l: { source: string; vestaStage?: string | null }): boolean {
  if (l.source !== "vesta") return false;
  const { index, offPath } = matchStage(l.vestaStage);
  return !offPath && index !== 8;
}
