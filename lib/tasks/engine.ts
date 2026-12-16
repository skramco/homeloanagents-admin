/**
 * The loan task engine: turns the task map plus a loan's facts (and what people and bots have
 * recorded) into the loan's checklist, with due dates, blocking, hard gates, sign-offs,
 * nudges and the regulatory dates to watch.
 *
 * Pure: no database or network. lib/tasks/store.ts saves the result.
 * Day counts are targets, not promises; nothing here is borrower-facing on its own.
 */

import {
  addCalendarDays,
  addMonths,
  businessDaysBetween,
  DEFAULT_CALENDAR,
  maxDate,
  stepDays,
  todayLA,
  type CalendarSettings,
  type DateKind,
  type DayType,
} from "./calendar";
import { evaluateTrigger, FACT_LABELS, type DateKey, type LoanFacts } from "./facts";
import {
  authorityLabel,
  DEVIATION_BY_CODE,
  DRY_FUNDING_STATES,
  PHASES,
  ROLE_LABEL,
  STATE_BY_CODE,
  TEMPLATE_BY_ID,
  TEMPLATES,
  type Anchor,
  type TaskTemplate,
} from "./map";

// ── types ──

export const STATUSES = [
  "not_started",
  "blocked",
  "ready",
  "in_progress",
  "waiting_on_borrower",
  "waiting_on_third_party",
  "needs_human",
  "done",
  "waived",
  "not_applicable",
] as const;
export type TaskStatus = (typeof STATUSES)[number];

export const STATUS_LABEL: Record<TaskStatus, string> = {
  not_started: "Waiting on event",
  blocked: "Blocked",
  ready: "Ready",
  in_progress: "In progress",
  waiting_on_borrower: "Waiting on borrower",
  waiting_on_third_party: "Waiting on third party",
  needs_human: "Needs a person",
  done: "Done",
  waived: "Waived",
  not_applicable: "Not applicable",
};

/** Statuses that clear a dependency. */
export const CLEARED: TaskStatus[] = ["done", "waived", "not_applicable"];
/** Statuses a person or bot can set by hand on an open task. */
export const MANUAL_STATUSES: TaskStatus[] = ["in_progress", "waiting_on_borrower", "waiting_on_third_party", "needs_human"];

export type Signoff = { by: string; role: string; at: string; name?: string | null; note?: string | null };

/** Who did a task's work. Separate from who signed it off: a bot can do the work, but a person signs off. */
export type DoerKind = "person" | "bot" | "vesta";
/** How the work was done: through the Vesta API, in the Vesta UI, outside Vesta, or read from Vesta's data. */
export type DoneVia = "vesta_api" | "vesta_ui" | "outside_vesta" | "vesta_data";
export const VIA_LABEL: Record<DoneVia, string> = {
  vesta_api: "through the Vesta API",
  vesta_ui: "in the Vesta UI",
  outside_vesta: "outside Vesta",
  vesta_data: "read from Vesta's data",
};
export type DoneBy = { kind: DoerKind; who: string; via: DoneVia | null; actingAs: string | null };

/** What has been recorded for one task on one loan (public.loan_tasks). */
export type TaskRow = {
  template_id: string;
  /** A status set by a person or bot: done, waived, not_applicable or one of MANUAL_STATUSES. */
  status: TaskStatus | null;
  completed_at: string | null;
  completed_by: string | null;
  /** person, bot or vesta (null on rows saved before this was recorded). */
  completed_by_kind?: DoerKind | null;
  completed_via?: DoneVia | null;
  /** The Vesta user a bot acted as (x-userId) when it did the work through the API. */
  acting_vesta_user?: string | null;
  evidence_ref: string | null;
  signoffs: Signoff[];
  waived_reason: string | null;
  waived_by: string | null;
  na_reason: string | null;
  na_by: string | null;
  nudge_count: number;
  last_nudge_at: string | null;
  next_nudge_at: string | null;
  assigned_human: string | null;
  /** As last saved, to spot a recompute. */
  window_start: string | null;
  due_at: string | null;
  reopened_reason: string | null;
  /** When the saved status last changed (migration 20261202010000_loan_tracking.sql). */
  status_since?: string | null;
};

export const blankRow = (template_id: string): TaskRow => ({
  template_id,
  status: null,
  completed_at: null,
  completed_by: null,
  evidence_ref: null,
  signoffs: [],
  waived_reason: null,
  waived_by: null,
  na_reason: null,
  na_by: null,
  nudge_count: 0,
  last_nudge_at: null,
  next_nudge_at: null,
  assigned_human: null,
  window_start: null,
  due_at: null,
  reopened_reason: null,
});

export type TaskSettings = {
  calendar: CalendarSettings;
  /** Hours between follow-ups to the same person about the same task (spec: 24 to 48). */
  nudgeIntervalHours: number;
  /** Follow-ups before the task goes to the MLO. */
  maxNudges: number;
  /** A hard gate due within this many general business days is at risk. */
  riskBusinessDays: number;
};

export const DEFAULT_SETTINGS: TaskSettings = { calendar: DEFAULT_CALENDAR, nudgeIntervalHours: 24, maxNudges: 3, riskBusinessDays: 2 };

export type Recipient = "borrower" | "agent" | "spouse" | "donor" | "landlord" | "lender";

export type Nudge = {
  recipient: Recipient;
  who: string;
  count: number;
  last: string | null;
  next: string | null;
  dueNow: boolean;
  escalate: boolean;
  why: string | null;
  /** Borrower-friendly wording, if this ask may go in the borrower's daily update. */
  ask: string | null;
};

export type ComputedTask = {
  t: TaskTemplate;
  status: TaskStatus;
  /** Why the task has this status, in a few words. */
  note: string | null;
  applies: "yes" | "confirm" | "no";
  /** Facts someone must confirm before we know whether the task applies. */
  confirm: string[];
  windowStart: string | null;
  dueDate: string | null;
  dueBasis: string;
  projected: boolean;
  ongoing: boolean;
  secondary: { date: string; label: string } | null;
  late: boolean;
  /** Business days until due (negative when late). */
  daysLeft: number | null;
  atRisk: boolean;
  blockedBy: string[];
  /** Open hard gates upstream (direct or indirect). A later step can't be marked done while any are open. */
  openGatesUpstream: string[];
  evidence: { label: string; date: string; source: string } | null;
  completedAt: string | null;
  completedBy: string | null;
  /** Who did the work and how, kept apart from who signed off (row.signoffs). */
  doneBy: DoneBy | null;
  needsSignoff: boolean;
  signoffsNeeded: number;
  signedOff: boolean;
  reopened: string | null;
  nudge: Nudge | null;
  row: TaskRow;
};

export type KeyDate = {
  key: string;
  label: string;
  date: string | null;
  kind: "deadline" | "earliest" | "expires" | "info";
  basis: string;
  tone: "ok" | "soon" | "late" | "muted";
  taskId?: string;
  /** The task that meets this date is done. */
  done?: boolean;
};

export type Alert = { tone: "attention" | "warn" | "info"; text: string };

export type Checklist = {
  facts: LoanFacts;
  today: string;
  tasks: ComputedTask[];
  byId: Map<string, ComputedTask>;
  keyDates: KeyDate[];
  alerts: Alert[];
  /** Facts that would settle which tasks apply, with the tasks waiting on each. */
  toConfirm: ConfirmQuestion[];
  summary: ChecklistSummary;
};

/** A yes/no question about the loan, and what a yes adds, in plain words. */
export type ConfirmQuestion = {
  fact: string;
  label: string;
  tasks: string[];
  /** "Adds 3 Illinois tasks" */
  effect: string;
  /** Each task the answer decides, for the hover text. */
  taskNames: string[];
};

export type ChecklistSummary = {
  total: number;
  done: number;
  open: number;
  late: number;
  lateHardGates: number;
  atRisk: number;
  needsHuman: number;
  waitingOnBorrower: number;
  blocked: number;
  /** The phase with the earliest open task. */
  currentPhase: string | null;
  next: { id: string; task: string; dueDate: string; daysLeft: number | null; hardGate: boolean } | null;
  nextRegulatory: { label: string; date: string } | null;
};

// ── evidence: Vesta dates that prove a task is done ──

export const EVIDENCE: Record<string, DateKey> = {
  "SU-01": "application_date",
  "SU-02": "file_created_at",
  "SU-04": "econsent_at",
  "SU-06": "credit_consent_at",
  "SU-09": "lock_date",
  "DS-05": "toolkit_sent_at",
  "DS-06": "counseling_list_sent_at",
  "DS-07": "valuation_notice_sent_at",
  "DS-11": "intent_to_proceed_at",
  "DS-17": "adverse_action_sent_at",
  "PR-02": "title_ordered_at",
  "PR-04": "flood_cert_at",
  "PR-05": "appraisal_ordered_at",
  "PR-07": "appraisal_scheduled_at",
  "PR-40": "submitted_to_uw_at",
  "UW-04": "conditional_approval_date",
  "UW-05": "appraisal_received_at",
  "UW-07": "appraisal_copy_sent_at",
  "CT-01": "cleared_to_close_at",
  "CT-09": "cd_received_at",
  "CL-01": "closing_docs_drawn_date",
  "FN-02": "funding_date",
  "FN-03": "funding_date",
  "FN-08": "mortgage_recorded_at",
  "PC-01": "mers_registered_at",
  "PC-03": "warehouse_shipped_at",
  "PC-06": "investor_shipped_at",
  "TX-03": "texas_notice_date",
};

/** Evidence that is only proof once the date is real, not an estimate. */
const NEEDS_ACTUAL = new Set<DateKey>(["funding_date", "closing_date"]);

// ── borrower-friendly asks (never rates, fees, APRs or guarantees; never in Mark's voice) ──

const BORROWER_ASK: Record<string, string> = {
  "SU-01": "Finish the last items on your application so we can prepare your disclosures.",
  "SU-04": "Give your consent to receive documents electronically (E-SIGN) in your portal.",
  "SU-05": "Answer (or choose not to answer) the government monitoring questions on your application.",
  "SU-06": "Authorize us to pull your credit.",
  "SU-10": "Send your fully signed purchase contract, with all addenda and counteroffers.",
  "SU-12": "Send the names, emails and phone numbers for both agents and the escrow or title company.",
  "SU-13": "Send your most recent mortgage statement for each loan on the property.",
  "SU-18": "Upload a photo of your government-issued ID.",
  "DS-10": "Sign the IRS 4506-C form and the borrower authorizations in your portal.",
  "DS-11": "Let us know in your portal that you'd like to move forward (intent to proceed).",
  "DS-13": "Pay the appraisal fee through the secure link in your portal.",
  "PR-07": "Confirm a time the appraiser can get into the property.",
  "PR-09": "Send the income documents on your needs list (for example recent paystubs and W-2s).",
  "PR-11": "Send your business tax returns, and a year-to-date profit and loss statement if we asked for one.",
  "PR-12": "Send your last 2 months of statements for each account you're using for this loan.",
  "PR-13": "Send a short letter explaining the large deposits we flagged, with any supporting documents.",
  "PR-14": "Send proof your earnest money cleared: a copy of the check or wire, and the statement showing it left your account.",
  "PR-15": "Send the signed gift letter and proof of the gift transfer.",
  "PR-16": "Send a short letter of explanation for the credit items we asked about.",
  "PR-17": "Send your landlord's contact details so we can verify your rental history.",
  "PR-19": "Send the mortgage statement, tax bill, insurance and any HOA statement for each other property you own.",
  "PR-20": "Choose your homeowners insurance company and ask them to send us the policy details.",
  "PR-21": "Send the declarations page for your current homeowners insurance.",
  "PR-22": "Get flood insurance for the property and send us the policy details.",
  "PR-27": "Send the contact details for the lender on your second mortgage.",
  "PR-33": "Tell us exactly how you want to hold title: each name as it should appear, and how title will be held.",
  "PR-34": "Send your certification of trust.",
  "PR-35": "Send a copy of the power of attorney document.",
  "PR-39": "Send the latest statement for each debt being paid off at closing.",
  "CN-03": "Send the letters of explanation we asked for.",
  "CN-04": "Send updated statements or paystubs so your documents are current for closing.",
  "CT-09": "Confirm you received your Closing Disclosure.",
  "CT-14": "Confirm your signing date, time and place, and everyone who needs to sign.",
  "CT-16": "Before sending your cash to close, call your settlement agent at a number you already know to confirm the wire instructions. We never send wire instructions by email.",
  "CL-07": "Wire your funds to the settlement agent, using instructions you've confirmed by phone.",
};

export function recipientOf(t: TaskTemplate): { recipient: Recipient; who: string } {
  const d = (t.nudge_detail ?? "").toLowerCase();
  if (/listing agent/.test(d)) return { recipient: "borrower", who: "Borrower (refi) or listing agent (purchase)" };
  if (/agent/.test(d)) return { recipient: "agent", who: "Real estate agents" };
  if (/spouse/.test(d)) return { recipient: "spouse", who: "Non-borrowing spouse" };
  if (/donor/.test(d)) return { recipient: "donor", who: "Borrower and gift donor" };
  if (/landlord/.test(d)) return { recipient: "landlord", who: "Borrower (landlord contact)" };
  if (/second lien/.test(d)) return { recipient: "borrower", who: "Borrower (second lien details)" };
  return { recipient: "borrower", who: "Borrower" };
}

export function borrowerAsk(t: TaskTemplate): string | null {
  // State tasks stay internal until Sentinel (compliance) reviews them (spec caveat 2).
  if (t.states !== "ALL") return null;
  return BORROWER_ASK[t.id] ?? null;
}

// ── dates ──

type Ctx = { f: LoanFacts; cal: CalendarSettings; today: string };

const isPrimaryRefi = (f: LoanFacts) => (f.loanType === "rate_term" || f.loanType === "cash_out") && f.occupancy === "primary";

/** When the LE counts as received: the actual date, or delivery + 3 specific business days. */
function leReceived(c: Ctx): { date: string | null; presumed: boolean } {
  if (c.f.dates.le_received_at) return { date: c.f.dates.le_received_at, presumed: false };
  if (c.f.dates.le_delivered_at) return { date: stepDays(c.f.dates.le_delivered_at, 3, "business_specific", c.cal, "earliest"), presumed: true };
  return { date: null, presumed: false };
}

function cdReceived(c: Ctx): { date: string | null; presumed: boolean } {
  if (c.f.dates.cd_received_at) return { date: c.f.dates.cd_received_at, presumed: false };
  if (c.f.dates.cd_delivered_at) return { date: stepDays(c.f.dates.cd_delivered_at, 3, "business_specific", c.cal, "earliest"), presumed: true };
  return { date: null, presumed: false };
}

/** Funding date: actual, else projected from closing (rescission on a primary refi; dry-funding states fund after review). */
export function projectedFunding(f: LoanFacts, cal: CalendarSettings): { date: string | null; projected: boolean; basis: string } {
  if (f.dates.funding_date && !f.projected.funding_date) return { date: f.dates.funding_date, projected: false, basis: "Funded" };
  const close = f.dates.closing_date;
  if (!close) return f.dates.funding_date ? { date: f.dates.funding_date, projected: true, basis: "Disbursement date in Vesta" } : { date: null, projected: true, basis: "No closing date" };
  if (isPrimaryRefi(f)) return { date: stepDays(close, 4, "business_specific", cal, "earliest"), projected: true, basis: "Closing + 4 specific business days (rescission)" };
  if (f.state && DRY_FUNDING_STATES.includes(f.state)) return { date: stepDays(close, 1, "business_general", cal, "earliest"), projected: true, basis: "Closing + 1 business day (dry funding)" };
  return { date: close, projected: f.projected.closing_date ?? false, basis: "Funds at signing" };
}

const quarterEnd = (iso: string) => {
  const y = Number(iso.slice(0, 4));
  const q = Math.floor((Number(iso.slice(5, 7)) - 1) / 3);
  return new Date(Date.UTC(y, q * 3 + 3, 0, 12)).toISOString().slice(0, 10);
};

const ONGOING_EVENTS = new Set(["recurring_until_phase_complete", "cd_issued_until_closing", "contract_deadlines", "le_or_cd_prepared"]);

type AnchorDate = { date: string; label: string; projected: boolean } | { waiting: string } | { ongoing: true };

function eventDate(event: string, c: Ctx, done: (id: string) => string | null): AnchorDate {
  const f = c.f;
  if (ONGOING_EVENTS.has(event)) return { ongoing: true };
  const m = /^task_complete:(.+)$/.exec(event);
  if (m) {
    const d = done(m[1]);
    return d ? { date: d, label: `${m[1]} done`, projected: false } : { waiting: `${m[1]} to be done` };
  }
  const pick = (k: DateKey, label: string): AnchorDate => (f.dates[k] ? { date: f.dates[k]!, label, projected: f.projected[k] ?? false } : { waiting: label.toLowerCase() });
  switch (event) {
    case "le_received": {
      const r = leReceived(c);
      return r.date ? { date: r.date, label: r.presumed ? "LE presumed received (mailbox rule)" : "LE received", projected: false } : { waiting: "the LE to be received" };
    }
    case "rate_lock_confirmed": return pick("lock_date", "Rate lock");
    case "changed_circumstance_known": return pick("changed_circumstance_at", "Changed circumstance");
    case "application_complete_or_decision": return pick("application_date", "Application");
    case "appraised_value_low": return f.flags.appraised_value_low ? pick("appraisal_received_at", "Low appraisal received") : { waiting: "a low appraisal" };
    case "contract_change_agreed": return pick("contract_change_at", "Contract change");
    case "note_date": return pick("closing_date", "Note date");
    case "rescission_notice_received": return pick("rescission_notice_at", "Rescission notice");
    case "final_title_policy_received": return pick("title_policy_received_at", "Final title policy");
    case "servicing_transfer_effective_date": return pick("servicing_transfer_date", "Servicing transfer");
    case "first_payment_due": return pick("first_payment_date", "First payment");
    case "conditional_approval_issued": return pick("conditional_approval_date", "Loan decision");
    case "calendar_quarter_end": {
      const fd = projectedFunding(f, c.cal);
      return fd.date ? { date: quarterEnd(fd.date), label: "Quarter end after funding", projected: fd.projected } : { waiting: "funding" };
    }
    case "closing_docs_drawn": {
      if (f.dates.closing_docs_drawn_date) return { date: f.dates.closing_docs_drawn_date, label: "Docs drawn", projected: false };
      if (f.dates.closing_date) return { date: stepDays(f.dates.closing_date, -2, "business_general", c.cal), label: "Docs drawn (projected C-2)", projected: true };
      return { waiting: "a closing date" };
    }
    default:
      return { waiting: event.replace(/_/g, " ") };
  }
}

function anchorDate(anchor: Anchor, event: string | null, c: Ctx, done: (id: string) => string | null): AnchorDate {
  const f = c.f;
  if (anchor === "app_day_0") return f.dates.application_date ? { date: f.dates.application_date, label: "Application (D0)", projected: false } : { waiting: "an application date" };
  if (anchor === "closing") return f.dates.closing_date ? { date: f.dates.closing_date, label: f.projected.closing_date ? "Scheduled closing" : "Closing", projected: f.projected.closing_date ?? false } : { waiting: "a closing date" };
  if (anchor === "funding") {
    const fd = projectedFunding(f, c.cal);
    return fd.date ? { date: fd.date, label: fd.projected ? `Projected funding (${fd.basis})` : "Funding", projected: fd.projected } : { waiting: "a closing or funding date" };
  }
  return eventDate(event ?? "", c, done);
}

const DAY_WORD: Record<DayType, string> = { business_general: "business days", business_specific: "specific business days", calendar: "calendar days" };

function offsetText(n: number, type: DayType) {
  return n === 0 ? "same day" : `${n > 0 ? "+" : "−"}${Math.abs(n)} ${DAY_WORD[type]}`;
}

// ── checklist ──

function applicability(t: TaskTemplate, f: LoanFacts): { applies: "yes" | "confirm" | "no"; reason: string | null; confirm: string[] } {
  if (f.loanType && !t.loan_types.includes(f.loanType)) return { applies: "no", reason: `Not used on a ${f.loanType.replace("_", "-")} loan`, confirm: [] };
  const confirm: string[] = [];
  if (!f.loanType && t.loan_types.length < 3) confirm.push("loan_type");
  if (t.states !== "ALL" && (!f.state || !t.states.includes(f.state))) return { applies: "no", reason: f.state ? `Only for ${t.states.join(", ")}` : "Property state unknown", confirm: [] };
  // Primary-residence refinance rules (spec section 4.3).
  if (["CL-02", "CL-10", "CL-11"].includes(t.id)) {
    const p = evaluateTrigger("primary_residence_refi", f);
    if (p.value === false) return { applies: "no", reason: "No rescission: not a primary-residence refinance", confirm: [] };
    if (p.value === null) confirm.push(...p.unknown);
  }
  // Texas 50(a)(6) only on a cash-out of a Texas homestead.
  if (/^TX-(0[2-9]|10)$/.test(t.id)) {
    const p = evaluateTrigger("homestead and cash_out", f);
    if (p.value === false) return { applies: "no", reason: "Not a Texas homestead cash-out", confirm: [] };
    if (p.value === null) confirm.push(...p.unknown);
  }
  if (t.conditional) {
    const r = evaluateTrigger(t.trigger, f);
    if (r.value === false) return { applies: "no", reason: `Only if ${(t.trigger ?? "").replace(/_/g, " ")}`, confirm: [] };
    if (r.value === null) confirm.push(...r.unknown);
  }
  const uniq = [...new Set(confirm)];
  return uniq.length ? { applies: "confirm", reason: null, confirm: uniq } : { applies: "yes", reason: null, confirm: [] };
}

/** Whether a task's completion needs a person's sign-off, and how many (wire release takes two people). */
export function signoffRule(t: TaskTemplate): { needed: number } {
  if (t.human_required !== "required") return { needed: 0 };
  return { needed: t.id === "FN-04" ? 2 : 1 };
}

/** Roles whose sign-off counts for a task. */
export function signoffRoles(t: TaskTemplate): string[] {
  const r = t.human_role ?? "";
  return r.split("_or_").filter(Boolean);
}

function countSignoffs(t: TaskTemplate, row: TaskRow, vestaSigned: boolean): { count: number; signed: boolean } {
  const need = signoffRule(t).needed;
  if (!need) return { count: 0, signed: true };
  const people = new Set(row.signoffs.map((s) => s.by));
  // An underwriter's decision recorded in Vesta (loan decision, clear to close) is the underwriter's own sign-off.
  const n = people.size + (vestaSigned ? 1 : 0);
  return { count: n, signed: n >= need };
}

/**
 * Rolling windows that reopen a finished task when dates move (spec section 9.2).
 * Returns task id → why it reopened.
 */
function rollingWindows(c: Ctx, rows: Map<string, TaskRow>, fundDate: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  const note = c.f.dates.closing_date;
  const doneOn = (id: string) => {
    const r = rows.get(id);
    return r?.status === "done" ? (r.completed_at?.slice(0, 10) ?? null) : null;
  };
  if (note) {
    const vvoeStart = stepDays(note, -10, "business_general", { ...c.cal, openDays: [1, 2, 3, 4, 5] }, "earliest");
    const vvoe = doneOn("CT-11");
    if (vvoe && vvoe < vvoeStart) out["CT-11"] = `Verbal VOE from ${vvoe} is more than 10 business days before the note date ${note}`;
    const oldest = c.f.dates.oldest_doc_date;
    if (oldest && addMonths(oldest, 4) < note) out["CN-04"] = `Documents dated ${oldest} will be over 4 months old at the note date ${note}`;
    const appr = c.f.dates.appraisal_effective_date;
    if (appr && addMonths(appr, 4) < note && doneOn("CN-05")) out["CN-05"] = `Appraisal effective ${appr} is over 4 months old at the note date`;
  }
  const lockExp = c.f.dates.lock_expires_at;
  if (lockExp && fundDate && lockExp < fundDate && doneOn("CN-08")) out["CN-08"] = `Lock expires ${lockExp}, before funding ${fundDate}`;
  const payoff = c.f.dates.payoff_good_through;
  if (payoff && fundDate && payoff < fundDate && doneOn("CT-06")) out["CT-06"] = `Payoff good through ${payoff}, before funding ${fundDate}`;
  return out;
}

export function buildChecklist(facts: LoanFacts, savedRows: TaskRow[] = [], settings: TaskSettings = DEFAULT_SETTINGS, now = new Date()): Checklist {
  const cal = settings.calendar;
  const today = todayLA(now);
  // An aged appraisal makes the 1004D task apply.
  const f: LoanFacts = { ...facts, flags: { ...facts.flags } };
  const note = f.dates.closing_date;
  if (f.flags.appraisal_subject_to_or_aged === undefined && f.dates.appraisal_effective_date && note) {
    f.flags.appraisal_subject_to_or_aged = addMonths(f.dates.appraisal_effective_date, 4) < note;
  }
  const c: Ctx = { f, cal, today };
  const rows = new Map(savedRows.map((r) => [r.template_id, r]));
  const fund = projectedFunding(f, cal);
  const reopen = rollingWindows(c, rows, fund.date);

  const memo = new Map<string, ComputedTask>();
  const visiting = new Set<string>();

  const compute = (id: string): ComputedTask | null => {
    const hit = memo.get(id);
    if (hit) return hit;
    const t = TEMPLATE_BY_ID.get(id);
    if (!t || visiting.has(id)) return null;
    visiting.add(id);
    const row = rows.get(id) ?? blankRow(id);
    const app = applicability(t, f);

    // Dependencies first.
    const deps = t.depends_on.map(compute).filter((d): d is ComputedTask => d !== null);
    const blockedBy = deps.filter((d) => !CLEARED.includes(d.status)).map((d) => d.t.id);
    const openGatesUpstream = [
      ...new Set(deps.flatMap((d) => [...(d.t.hard_gate && !CLEARED.includes(d.status) ? [d.t.id] : []), ...d.openGatesUpstream])),
    ];

    // Evidence from Vesta.
    const evKey = EVIDENCE[id];
    let evidence: ComputedTask["evidence"] = null;
    if (evKey && f.dates[evKey] && !(NEEDS_ACTUAL.has(evKey) && f.projected[evKey])) {
      evidence = { label: evKey, date: f.dates[evKey]!, source: f.from[`date:${evKey}`] ?? "vesta" };
    }
    // Classification is done once Vesta has the purpose, occupancy and state.
    if (id === "SU-07" && f.loanType && f.occupancy && f.state && f.from.loanType === "vesta" && f.from.occupancy === "vesta" && f.dates.application_date) {
      evidence = { label: "application_date", date: f.dates.application_date, source: "vesta" };
    }
    if (id === "DS-14" && f.dates.le_latest_sent_at && f.dates.lock_date && f.dates.le_latest_sent_at >= f.dates.lock_date) {
      evidence = { label: "le_latest_sent_at", date: f.dates.le_latest_sent_at, source: "vesta" };
    }
    // The task's own Vesta field (vesta-proof.ts): filled in Vesta, or from the task here.
    const proof = f.proof?.[id];
    if (!evidence && proof) evidence = { label: proof.label, date: proof.date, source: "vesta" };
    const vestaSigned = Boolean(evidence) && /underwriter/.test(t.human_role ?? "");

    // Dates.
    const doneDate = (depId: string) => compute(depId)?.completedAt?.slice(0, 10) ?? null;
    let target = t.target;
    let basisNote = "";
    if (id === "FN-03" && f.loanType && !isPrimaryRefi(f)) {
      target = { ...target, offset_start: 0, offset_end: 0 };
      basisNote = " (no rescission: funds at signing)";
    }
    const a = anchorDate(target.anchor, target.event, c, doneDate);
    let windowStart: string | null = null;
    let dueDate: string | null = null;
    let dueBasis = target.text;
    let projected = false;
    const ongoing = "ongoing" in a || (target.recurring && target.offset_end === null);
    if ("date" in a) {
      const type: DayType = target.day_type ?? "calendar";
      const startKind: DateKind = "earliest";
      if (target.offset_start !== null) windowStart = stepDays(a.date, target.offset_start, type, cal, startKind);
      if (target.offset_end !== null) dueDate = stepDays(a.date, target.offset_end, type, cal, "deadline");
      else if (target.offset_start === null && target.anchor === "event" && /^task_complete:/.test(target.event ?? "")) dueDate = a.date;
      else if (target.offset_start === null) windowStart = a.date;
      projected = a.projected;
      dueBasis = `${target.text}: ${a.label} ${a.date}${target.offset_end !== null && target.offset_end !== 0 ? `, ${offsetText(target.offset_end, type)}` : ""}${basisNote}`;
    } else if ("waiting" in a) {
      dueBasis = `${target.text}: waiting on ${a.waiting}`;
    } else {
      dueBasis = `${target.text}: ongoing until the phase ends`;
    }
    let secondary: ComputedTask["secondary"] = null;
    if (target.secondary) {
      const s = anchorDate(target.secondary.anchor, null, c, doneDate);
      if ("date" in s) secondary = { date: stepDays(s.date, target.secondary.offset, target.day_type ?? "business_general", cal), label: `Recheck ${target.secondary.anchor === "closing" ? `C${target.secondary.offset >= 0 ? "+" : ""}${target.secondary.offset}` : ""}`.trim() };
    }

    // Status.
    const sign = countSignoffs(t, row, vestaSigned);
    const needsSignoff = signoffRule(t).needed > 0;
    let status: TaskStatus;
    let note: string | null = null;
    let completedAt: string | null = null;
    let completedBy: string | null = null;
    let doneBy: DoneBy | null = null;
    const reopened = reopen[id] ?? null;
    const rowDone = row.status === "done" && !reopened;

    if (app.applies === "no") {
      status = "not_applicable";
      note = app.reason;
    } else if (row.status === "not_applicable") {
      status = "not_applicable";
      note = row.na_reason;
    } else if (row.status === "waived") {
      status = "waived";
      note = row.waived_reason;
    } else if (evidence || rowDone) {
      completedAt = rowDone ? row.completed_at ?? evidence?.date ?? null : evidence?.date ?? null;
      completedBy = rowDone ? row.completed_by : "Vesta";
      doneBy = rowDone
        ? { kind: row.completed_by_kind ?? (row.completed_by === "Vesta" ? "vesta" : "person"), who: row.completed_by ?? "Unknown", via: row.completed_via ?? null, actingAs: row.acting_vesta_user ?? null }
        : { kind: "vesta", who: "Vesta", via: "vesta_data", actingAs: null };
      if (needsSignoff && !sign.signed) {
        status = "needs_human";
        note = `Done${evidence && !rowDone ? " in Vesta" : ""}; waiting for ${signoffRule(t).needed - sign.count > 1 ? `${signoffRule(t).needed - sign.count} sign-offs` : "sign-off"} (${signoffRoles(t).map((r) => ROLE_LABEL[r] ?? r).join(" or ")})`;
        completedAt = null;
      } else {
        status = "done";
        note = evidence && !rowDone ? `Vesta: ${evidence.date}` : row.evidence_ref;
      }
    } else if (blockedBy.length) {
      status = "blocked";
      note = `Waiting on ${blockedBy.join(", ")}`;
    } else if (app.applies === "confirm") {
      status = "needs_human";
      note = `To confirm: ${app.confirm.map((k) => (k === "loan_type" ? "loan type" : k.replace(/_/g, " "))).join(", ")}`;
    } else if (row.status && MANUAL_STATUSES.includes(row.status)) {
      status = row.status;
    } else if ("waiting" in a && !ongoing) {
      status = "not_started";
      note = `Waiting on ${a.waiting}`;
    } else if (t.nudge === "yes" && recipientOf(t).recipient !== "borrower") {
      status = "waiting_on_third_party";
    } else if (t.nudge === "yes" && borrowerAsk(t)) {
      // Needs something from the borrower before anyone can finish it.
      status = "waiting_on_borrower";
    } else {
      status = "ready";
    }
    if (reopened && !CLEARED.includes(status)) note = `Reopened: ${reopened}`;

    const open = !CLEARED.includes(status);
    const late = open && Boolean(dueDate) && dueDate! < today;
    const daysLeft = open && dueDate ? businessDaysBetween(today, dueDate, "business_general", cal) : null;
    const atRisk = open && t.hard_gate && daysLeft !== null && daysLeft <= settings.riskBusinessDays;

    // Nudges.
    let nudge: Nudge | null = null;
    if (status === "waiting_on_borrower" || status === "waiting_on_third_party" || (t.nudge === "sometimes" && row.status === "waiting_on_borrower")) {
      const r = recipientOf(t);
      const last = row.last_nudge_at;
      const next = row.next_nudge_at ?? (last ? new Date(new Date(last).getTime() + settings.nudgeIntervalHours * 3600_000).toISOString() : now.toISOString());
      const escalate = row.nudge_count >= settings.maxNudges || late || atRisk;
      nudge = {
        ...r,
        count: row.nudge_count,
        last,
        next,
        dueNow: new Date(next).getTime() <= now.getTime(),
        escalate,
        why: escalate ? (late ? "Late" : atRisk ? "Hard gate at risk" : `${row.nudge_count} follow-ups with no answer`) : null,
        ask: r.recipient === "borrower" ? borrowerAsk(t) : null,
      };
    }

    const ct: ComputedTask = {
      t,
      status,
      note,
      applies: app.applies,
      confirm: app.confirm,
      windowStart,
      dueDate,
      dueBasis,
      projected,
      ongoing,
      secondary,
      late,
      daysLeft,
      atRisk,
      blockedBy,
      openGatesUpstream,
      evidence,
      completedAt,
      completedBy,
      doneBy,
      needsSignoff,
      signoffsNeeded: signoffRule(t).needed,
      signedOff: sign.signed,
      reopened,
      nudge,
      row,
    };
    visiting.delete(id);
    memo.set(id, ct);
    return ct;
  };

  const tasks = TEMPLATES.map((t) => compute(t.id)).filter((x): x is ComputedTask => x !== null);
  // State tasks for other states are left out entirely; everything else is shown, even when not applicable.
  const shown = tasks.filter((x) => x.t.states === "ALL" || (f.state && x.t.states.includes(f.state)));
  shown.sort((a, b) => a.t.phase_order - b.t.phase_order || sortKey(a).localeCompare(sortKey(b)));
  const byId = new Map(shown.map((x) => [x.t.id, x]));

  const toConfirmMap = new Map<string, string[]>();
  for (const x of shown) if (x.applies === "confirm" && x.status !== "not_applicable") for (const k of x.confirm) toConfirmMap.set(k, [...(toConfirmMap.get(k) ?? []), x.t.id]);
  const toConfirm = [...toConfirmMap.entries()].map(([fact, ids]): ConfirmQuestion => ({
    fact,
    label: fact === "loan_type" ? "What kind of loan is this?" : FACT_LABELS[fact] ?? fact.replace(/_/g, " "),
    tasks: ids,
    effect: confirmEffect(fact, ids),
    taskNames: ids.map((id) => `${id}: ${TEMPLATE_BY_ID.get(id)?.task ?? ""}`),
  }));

  const keyDates = regulatoryDates(c, fund, byId);
  const alerts = loanAlerts(c, fund);
  return { facts: f, today, tasks: shown, byId, keyDates, alerts, toConfirm, summary: summarize(shown, keyDates, today) };
}

const sortKey = (x: ComputedTask) => `${x.dueDate ?? x.windowStart ?? "9999"}|${x.t.id}`;

function summarize(tasks: ComputedTask[], keyDates: KeyDate[], today: string): ChecklistSummary {
  const live = tasks.filter((x) => x.status !== "not_applicable");
  const open = live.filter((x) => !CLEARED.includes(x.status));
  const next = [...open].filter((x) => x.dueDate).sort((a, b) => (a.dueDate! < b.dueDate! ? -1 : a.dueDate! > b.dueDate! ? 1 : Number(b.t.hard_gate) - Number(a.t.hard_gate)))[0];
  const firstOpen = [...open].sort((a, b) => a.t.phase_order - b.t.phase_order)[0];
  const reg = keyDates.filter((k) => k.date && k.kind === "deadline" && !k.done && (k.tone === "late" || k.date >= today)).sort((a, b) => (a.date! < b.date! ? -1 : 1))[0];
  return {
    total: live.length,
    done: live.length - open.length,
    open: open.length,
    late: open.filter((x) => x.late).length,
    lateHardGates: open.filter((x) => x.late && x.t.hard_gate).length,
    atRisk: open.filter((x) => x.atRisk && !x.late).length,
    needsHuman: open.filter((x) => x.status === "needs_human").length,
    waitingOnBorrower: open.filter((x) => x.status === "waiting_on_borrower").length,
    blocked: open.filter((x) => x.status === "blocked").length,
    currentPhase: firstOpen?.t.phase ?? (live.length ? PHASES[PHASES.length - 1].name : null),
    next: next ? { id: next.t.id, task: next.t.task, dueDate: next.dueDate!, daysLeft: next.daysLeft, hardGate: next.t.hard_gate } : null,
    nextRegulatory: reg ? { label: reg.label, date: reg.date! } : null,
  };
}

// ── regulatory dates shown on every loan (spec section 5) ──

function regulatoryDates(c: Ctx, fund: ReturnType<typeof projectedFunding>, byId: Map<string, ComputedTask>): KeyDate[] {
  const { f, cal, today } = c;
  const out: KeyDate[] = [];
  const tone = (date: string | null, kind: KeyDate["kind"], doneTask?: string): KeyDate["tone"] => {
    if (!date) return "muted";
    if (doneTask && byId.get(doneTask) && CLEARED.includes(byId.get(doneTask)!.status)) return "ok";
    if (kind === "earliest" || kind === "info") return "ok";
    if (date < today) return "late";
    return businessDaysBetween(today, date, "business_general", cal) <= 2 ? "soon" : "ok";
  };
  const add = (k: Omit<KeyDate, "tone">, doneTask?: string) => {
    const t = doneTask ? byId.get(doneTask) : undefined;
    out.push({ ...k, tone: tone(k.date, k.kind, doneTask), done: Boolean(t && CLEARED.includes(t.status)) });
  };

  const app = f.dates.application_date ?? null;
  add({ key: "le_due", label: "LE due", date: app ? stepDays(app, 3, "business_general", cal) : null, kind: "deadline", basis: app ? `Application ${app} + 3 business days` : "No application date", taskId: "DS-03" }, "DS-03");

  const le = leReceived(c);
  const cd = cdReceived(c);
  const fromLe = f.dates.le_delivered_at ? stepDays(f.dates.le_delivered_at, 7, "business_specific", cal, "earliest") : null;
  const fromCd = cd.date ? stepDays(cd.date, 3, "business_specific", cal, "earliest") : null;
  let earliest = maxDate(fromLe, fromCd);
  let basis = [fromLe ? `LE delivered ${f.dates.le_delivered_at} + 7 specific business days` : "LE not delivered yet", fromCd ? `CD received ${cd.date}${cd.presumed ? " (presumed)" : ""} + 3` : "CD not delivered yet"].join("; ");
  if (f.state === "TX" && f.loanType === "cash_out" && f.occupancy === "primary") {
    const tx = maxDate(app, f.dates.texas_notice_date);
    const txDate = tx ? addCalendarDays(tx, 12) : null;
    earliest = maxDate(earliest, txDate);
    basis += txDate ? `; Texas 12-day notice: ${txDate}` : "; Texas 12-day notice not sent";
  }
  add({ key: "earliest_closing", label: "Earliest closing", date: earliest, kind: "earliest", basis: f.dates.vesta_earliest_closing ? `${basis}. Vesta says ${f.dates.vesta_earliest_closing}.` : basis, taskId: "DS-12" });
  if (le.date) add({ key: "le_received", label: le.presumed ? "LE presumed received" : "LE received", date: le.date, kind: "info", basis: le.presumed ? "Delivered + 3 specific business days (mailbox rule)" : "Receipt recorded" });

  const close = f.dates.closing_date ?? null;
  const closeNote = close ? `${f.projected.closing_date ? "scheduled closing" : "closing"} ${close}` : "No closing date";
  add({ key: "last_revised_le", label: "Last revised LE received by", date: close ? stepDays(close, -4, "business_specific", cal) : null, kind: "deadline", basis: close ? `${closeNote} − 4 specific business days` : closeNote, taskId: "DS-16" });
  const cdBy = close ? stepDays(close, -3, "business_specific", cal) : null;
  add({ key: "cd_received_by", label: "CD received by", date: cdBy, kind: "deadline", basis: close ? `${closeNote} − 3 specific business days` : closeNote, taskId: "CT-08" }, "CT-08");
  add({ key: "cd_send_by", label: "CD sent by (if receipt isn't confirmed)", date: cdBy ? stepDays(cdBy, -3, "business_specific", cal) : null, kind: "deadline", basis: "CD received-by date − 3 specific business days (mailbox rule)" }, "CT-08");

  if (f.loanType && f.loanType !== "purchase") {
    if (f.occupancy === "primary") {
      const sign = close;
      const resc = f.dates.rescission_expires_at ?? (sign ? stepDays(sign, 3, "business_specific", cal, "earliest") : null);
      add({ key: "rescission", label: "Rescission ends (midnight)", date: resc, kind: "expires", basis: f.dates.rescission_expires_at ? "Vesta rescission date" : sign ? `Signing ${sign} + 3 specific business days` : "No closing date", taskId: "CL-10" });
      add({ key: "earliest_funding", label: "Earliest funding", date: resc ? stepDays(resc, 1, "business_specific", cal, "earliest") : null, kind: "earliest", basis: "Next specific business day after rescission", taskId: "FN-03" });
    }
  }
  if (close) {
    add({ key: "vvoe_window", label: "Verbal VOE no earlier than", date: stepDays(close, -10, "business_general", { ...cal, openDays: [1, 2, 3, 4, 5] }, "earliest"), kind: "earliest", basis: "Note date − 10 business days (weekends and federal holidays excluded)", taskId: "CT-11" });
  }
  if (f.dates.oldest_doc_date) add({ key: "docs_expire", label: "Oldest documents expire", date: addMonths(f.dates.oldest_doc_date, 4), kind: "expires", basis: `Document dated ${f.dates.oldest_doc_date} + 4 months; must be on or after the note date`, taskId: "CN-04" });
  if (f.dates.appraisal_effective_date) {
    add({ key: "appraisal_update", label: "Appraisal needs a 1004D after", date: addMonths(f.dates.appraisal_effective_date, 4), kind: "expires", basis: `Effective ${f.dates.appraisal_effective_date} + 4 months`, taskId: "CN-05" });
    add({ key: "appraisal_new", label: "New appraisal needed after", date: addMonths(f.dates.appraisal_effective_date, 12), kind: "expires", basis: `Effective ${f.dates.appraisal_effective_date} + 12 months`, taskId: "CN-05" });
  }
  if (f.dates.lock_expires_at) add({ key: "lock_expires", label: "Lock expires", date: f.dates.lock_expires_at, kind: "expires", basis: fund.date ? `Must cover funding ${fund.date}${fund.projected ? " (projected)" : ""}` : "From Vesta", taskId: "CN-08" });
  if (f.state === "TX" && f.loanType === "cash_out" && close) add({ key: "tx_fees", label: "Texas final itemized fees by", date: stepDays(close, -1, "business_general", cal), kind: "deadline", basis: "Closing − 1 business day", taskId: "TX-07" }, "TX-07");
  if (fund.date) add({ key: "funding", label: fund.projected ? "Projected funding" : "Funded", date: fund.date, kind: "info", basis: fund.basis });
  return out;
}

function loanAlerts(c: Ctx, fund: ReturnType<typeof projectedFunding>): Alert[] {
  const { f, today } = c;
  const out: Alert[] = [];
  if (!f.state) out.push({ tone: "warn", text: "Property state unknown, so state tasks aren't on this checklist yet." });
  else {
    const s = STATE_BY_CODE.get(f.state);
    if (!s) out.push({ tone: "attention", text: `${f.state} isn't one of the approved states. Check authority before doing anything else.` });
    else if (s.authority === "temporary_authority") {
      const exp = s.ta_expires_no_later_than;
      const soon = exp && exp <= addCalendarDays(today, 30);
      out.push({ tone: exp && exp < today ? "attention" : soon ? "warn" : "info", text: `${s.name}: ${authorityLabel(s.code)} since ${s.effective_date}. Temporary authority ends no later than ${exp}.` });
    }
    const dev = DEVIATION_BY_CODE.get(f.state);
    if (dev?.dry_funding) out.push({ tone: "info", text: `${dev.name} is a dry-funding state: the lock, payoff good-through and document dates must cover funding (${fund.date ?? "not projected yet"}), not signing.` });
  }
  if (!f.loanType) out.push({ tone: "warn", text: "Loan type unknown (purchase, rate-and-term or cash-out), so some tasks need confirming." });
  if (f.loanType && f.loanType !== "purchase" && !f.occupancy) out.push({ tone: "warn", text: "Occupancy unknown, so we can't tell yet whether rescission applies." });
  if (f.dates.lock_expires_at && fund.date && f.dates.lock_expires_at < fund.date) out.push({ tone: "attention", text: `Lock expires ${f.dates.lock_expires_at}, before ${fund.projected ? "projected " : ""}funding on ${fund.date}. Mark decides on an extension.` });
  if (f.dates.appraisal_effective_date && f.dates.closing_date && addMonths(f.dates.appraisal_effective_date, 12) < f.dates.closing_date) out.push({ tone: "attention", text: "The appraisal will be over 12 months old at closing: a new appraisal is needed." });
  return out;
}

// ── helpers for people and pages ──

/** "If yes, adds 3 Illinois tasks": what answering the question changes, without task IDs. */
export function confirmEffect(fact: string, ids: string[]): string {
  const states = new Set(ids.map((id) => TEMPLATE_BY_ID.get(id)?.states).flatMap((s) => (s && s !== "ALL" && s.length === 1 ? [s[0]] : s === "ALL" ? ["ALL"] : ["MANY"])));
  const only = states.size === 1 ? [...states][0] : null;
  const place = only && only !== "ALL" && only !== "MANY" ? `${STATE_BY_CODE.get(only)?.name ?? only} ` : "";
  const n = ids.length;
  if (fact === "loan_type") return `Decides which of ${n} task${n === 1 ? "" : "s"} apply`;
  return `If yes, adds ${n === 1 ? "1" : n} ${place}task${n === 1 ? "" : "s"}`;
}

/** Why this task can't be marked done yet (by a person or a bot), or null when it can. */
export function completionBlocker(x: ComputedTask): string | null {
  if (x.blockedBy.length) return `Finish ${x.blockedBy.join(", ")} first.`;
  // Hard gates: a later step can't be marked done while an upstream hard gate is open.
  if (x.openGatesUpstream.length) return `Hard gate${x.openGatesUpstream.length > 1 ? "s" : ""} ${x.openGatesUpstream.join(", ")} must be done first.`;
  return null;
}

export function dueText(x: Pick<ComputedTask, "dueDate" | "daysLeft" | "late" | "ongoing" | "status" | "projected">): string {
  if (CLEARED.includes(x.status)) return "";
  if (x.ongoing) return "Ongoing";
  if (!x.dueDate) return "No date yet";
  const d = x.daysLeft ?? 0;
  const when = x.late ? `${-d || 1} business day${(-d || 1) === 1 ? "" : "s"} late` : d === 0 ? "Due today" : `${d} business day${d === 1 ? "" : "s"} left`;
  return `${when}${x.projected ? " (target)" : ""}`;
}
