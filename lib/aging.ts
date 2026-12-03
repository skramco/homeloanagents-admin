/**
 * How long each loan has sat and what it is waiting on, for the Command center, Pipeline and
 * loan page. Pure: give it the loan, its task checklist, what the tracking table says and the
 * targets.
 */

import type { Loan } from "./types";
import type { Tracking } from "./tracking";
import type { PipelineTaskInfo } from "./tasks/service";
import { CLEARED, type ComputedTask } from "./tasks/engine";
import { businessDaysBetween, todayLA } from "./tasks/calendar";
import { matchStage, VESTA_STAGES } from "./tasks/stages";
import type { Targets } from "./tasks/targets";

export type WaitingWho = "Us" | "Borrower" | "Third party" | "UFF underwriting" | "Bots" | "Nothing";

export type LoanAging = {
  stageName: string | null;
  stageIndex: number;
  offPath: string | null;
  /** True for loans still being worked: on the path and not yet Shipped. */
  active: boolean;
  enteredAt: string | null;
  estimated: boolean;
  /** Business days in the current Vesta stage. */
  stageDays: number | null;
  stageTarget: number | null;
  stageOver: boolean;
  stageNear: boolean;
  waiting: { who: WaitingWho; what: string; taskId: string | null; since: string | null; days: number | null; over: boolean };
  stuck: boolean;
  stuckWhy: string | null;
  owner: string;
  ownerAssigned: boolean;
  closing: string | null;
  lockExpires: string | null;
  lockDays: number | null;
  closeDays: number | null;
  lateHardGates: number;
  /** Higher sorts first. */
  urgency: number;
};

const laDay = (iso: string) => todayLA(new Date(iso));
export const bdSince = (iso: string | null | undefined, today = todayLA()) => (iso ? Math.max(0, businessDaysBetween(laDay(iso), today, "business_general")) : null);
const bdUntil = (day: string | null | undefined, today = todayLA()) => (day ? businessDaysBetween(today, day.slice(0, 10), "business_general") : null);

/** The person a loan goes to when nobody has assigned it: front of the file to Processor 1, the rest to Processor 2. */
export const defaultOwner = (stageIndex: number) => (stageIndex >= 0 && stageIndex <= 1 ? "Processor 1" : "Processor 2");

const urgencyOf = (x: ComputedTask) => Number(x.late) * 4 + Number(x.t.hard_gate) * 2 + Number(x.atRisk);

function waitingOn(tasks: ComputedTask[], stageIndex: number, targets: Targets, today: string): LoanAging["waiting"] {
  const open = tasks.filter((x) => !CLEARED.includes(x.status) && x.status !== "not_started" && x.status !== "blocked");
  const pick = (status: ComputedTask["status"]) => open.filter((x) => x.status === status).sort((a, b) => urgencyOf(b) - urgencyOf(a) || (a.row.status_since ?? "9").localeCompare(b.row.status_since ?? "9"))[0];
  const order: [ComputedTask["status"], WaitingWho][] = [
    ["needs_human", "Us"],
    ["waiting_on_borrower", "Borrower"],
    ["waiting_on_third_party", "Third party"],
  ];
  for (const [status, who] of order) {
    const x = pick(status);
    if (!x) continue;
    const since = x.row.status_since ?? null;
    const days = bdSince(since, today);
    const limit = targets.statuses[status];
    return { who, what: x.t.task, taskId: x.t.id, since, days, over: days !== null && limit !== undefined && days > limit };
  }
  if (stageIndex === 3) return { who: "UFF underwriting", what: "Underwriting review", taskId: null, since: null, days: null, over: false };
  const bot = pick("ready") ?? pick("in_progress");
  if (bot) {
    const since = bot.row.status_since ?? null;
    const days = bdSince(since, today);
    const limit = targets.statuses[bot.status];
    return { who: "Bots", what: `${bot.t.owner_bot_name}: ${bot.t.task}`, taskId: bot.t.id, since, days, over: days !== null && limit !== undefined && days > limit };
  }
  return { who: "Nothing", what: "No open task is waiting", taskId: null, since: null, days: null, over: false };
}

export function loanAging(l: Loan, info: PipelineTaskInfo | undefined, tr: Tracking | undefined, targets: Targets, today = todayLA()): LoanAging {
  const { index: stageIndex, offPath } = matchStage(l.vestaStage);
  const stageName = offPath ?? (stageIndex >= 0 ? VESTA_STAGES[stageIndex].name : l.vestaStage ?? null);
  const active = l.source === "vesta" && !offPath && stageIndex !== 8;
  // Only trust the tracked entry date when it is for the stage the loan is in now.
  const sameStage = tr?.stage && l.vestaStage && tr.stage.trim().toLowerCase() === l.vestaStage.trim().toLowerCase();
  const enteredAt = sameStage ? tr?.enteredAt ?? null : null;
  const stageDays = bdSince(enteredAt, today);
  const stageTarget = stageIndex >= 0 ? targets.stages[VESTA_STAGES[stageIndex].name] ?? null : null;
  const stageOver = stageDays !== null && stageTarget !== null && stageDays > stageTarget;
  const stageNear = stageDays !== null && stageTarget !== null && !stageOver && stageDays >= stageTarget;
  const tasks = info?.tasks ?? [];
  const waiting = active ? waitingOn(tasks, stageIndex, targets, today) : { who: "Nothing" as const, what: offPath ?? "Not active", taskId: null, since: null, days: null, over: false };
  const closing = info?.facts.dates.closing_date ?? l.taskFacts?.closing ?? null;
  const lockExpires = info?.facts.dates.lock_expires_at ?? l.taskFacts?.lockExpires ?? null;
  const lockDays = bdUntil(lockExpires, today);
  const closeDays = bdUntil(closing, today);
  const lateHardGates = info?.summary.lateHardGates ?? 0;
  const stuck = active && (stageOver || waiting.over);
  const stuckWhy = !stuck
    ? null
    : stageOver
      ? `${stageName} ${stageDays} business days (target ${stageTarget})`
      : `${waiting.who === "Us" ? "Waiting on us" : `Waiting on ${waiting.who.toLowerCase()}`} ${waiting.days} business days: ${waiting.what}`;
  const owner = tr?.owner ?? defaultOwner(stageIndex);
  let urgency = 0;
  if (active) {
    urgency += lateHardGates * 1000;
    if (stuck) urgency += 400 + Math.max(stageDays !== null && stageTarget !== null ? stageDays - stageTarget : 0, waiting.days ?? 0) * 20;
    if (waiting.who === "Us") urgency += 150;
    if (lockDays !== null && lockDays >= 0 && lockDays <= 5) urgency += 120 + (5 - lockDays) * 10;
    if (closeDays !== null && closeDays >= 0 && closeDays <= 5) urgency += 100 + (5 - closeDays) * 10;
    urgency += (info?.summary.late ?? 0) * 10;
  }
  return {
    stageName,
    stageIndex,
    offPath,
    active,
    enteredAt,
    estimated: Boolean(sameStage && tr?.estimated),
    stageDays,
    stageTarget,
    stageOver,
    stageNear,
    waiting,
    stuck,
    stuckWhy,
    owner,
    ownerAssigned: Boolean(tr?.owner),
    closing,
    lockExpires,
    lockDays,
    closeDays,
    lateHardGates,
    urgency,
  };
}

/** "3h", "2d 4h", "5d": how long ago, for queue rows. */
export function ageText(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "";
  const mins = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60_000));
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  const rest = h % 24;
  return d < 3 && rest ? `${d}d ${rest}h` : `${d}d`;
}

export const hoursSince = (iso: string | null | undefined, now = Date.now()) => (iso ? (now - new Date(iso).getTime()) / 3600_000 : null);
