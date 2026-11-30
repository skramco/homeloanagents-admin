/**
 * The HomeLoanAgents loan task map (loan-task-map.json): 255 task templates, 15 bots,
 * 20 states and their deviations, business-day rules and citations. Source of truth for every
 * per-loan checklist. Typed here; never edited at runtime.
 */

import raw from "./loan-task-map.json";
import type { DayType } from "./calendar";

export type LoanType = "purchase" | "rate_term" | "cash_out";
export type Anchor = "app_day_0" | "closing" | "funding" | "event";
export type GateType = "regulatory" | "agency_or_investor" | "contractual" | "soft";
export type HumanRequired = "required" | "optional" | "none";
export type NudgeLevel = "yes" | "sometimes" | "no";

export type TaskTemplate = {
  id: string;
  phase: string;
  phase_order: number;
  task: string;
  loan_types: LoanType[];
  states: "ALL" | string[];
  state_group: string | null;
  conditional: boolean;
  trigger: string | null;
  target: {
    text: string;
    anchor: Anchor;
    event: string | null;
    offset_start: number | null;
    offset_end: number | null;
    day_type: DayType | null;
    secondary: { anchor: Anchor; offset: number } | null;
    recurring: boolean;
  };
  gate_type: GateType;
  hard_gate: boolean;
  hard_deadline_rule: string | null;
  depends_on: string[];
  blocks: string[];
  prerequisite_text: string;
  output: string;
  nudge: NudgeLevel;
  nudge_detail: string | null;
  owner_bot: string;
  owner_bot_name: string;
  human_required: HumanRequired;
  human_role: string | null;
  sources: string[];
};

export type StateInfo = {
  code: string;
  name: string;
  authority: "licensed" | "temporary_authority";
  status_text: string;
  effective_date: string | null;
  ta_expires_no_later_than: string | null;
  copy_rule: string;
};

export type StateDeviation = {
  code: string;
  name: string;
  status_text: string;
  closing_type: string;
  funding_type: string;
  dry_funding: boolean;
  security_instrument: string;
  foreclosure: string;
  community_property: string;
  community_property_citation: string | null;
  extra_disclosures_or_tasks: string;
  taxes_and_fees_to_confirm: string;
  title_rates: string;
  responsible_bots: string[];
  citations: string;
  not_verified: string | null;
  state_task_ids: string[];
};

export type TaskBot = { id: string; name: string; owns: string; human_supervisor: string; task_ids: string[] };
export type HumanRoleInfo = { id: string; keeps: string };
export type Source = { id: string; title: string; url: string };
export type Phase = { order: number; name: string; id: string };

type TaskMap = {
  schema_version: string;
  generated_at: string;
  title: string;
  company: { dba: string; legal_name: string; nmls: string };
  mlo: { name: string; nmls: string };
  disclaimers: string[];
  enums: Record<string, unknown>;
  business_day_rules: Record<string, unknown> & { federal_legal_public_holidays: Record<string, string[] | string> };
  phases: Phase[];
  typical_timelines_calendar_days: Record<string, Record<string, [number, number]>>;
  states: StateInfo[];
  state_deviations: StateDeviation[];
  bots: TaskBot[];
  human_roles: HumanRoleInfo[];
  sources: Source[];
  counts: { total_tasks: number; baseline_tasks: number; state_tasks: number; baseline_by_loan_type: Record<LoanType, number>; state_tasks_by_state: Record<string, number> };
  tasks: TaskTemplate[];
};

export const TASK_MAP = raw as unknown as TaskMap;
export const SCHEMA_VERSION = TASK_MAP.schema_version;
export const TEMPLATES = TASK_MAP.tasks;
export const TEMPLATE_BY_ID = new Map(TEMPLATES.map((t) => [t.id, t]));
export const PHASES = [...TASK_MAP.phases].sort((a, b) => a.order - b.order);
export const BOTS = TASK_MAP.bots;
export const BOT_BY_ID = new Map(BOTS.map((b) => [b.id, b]));
export const SOURCE_BY_ID = new Map(TASK_MAP.sources.map((s) => [s.id, s]));
export const STATE_BY_CODE = new Map(TASK_MAP.states.map((s) => [s.code, s]));
export const DEVIATION_BY_CODE = new Map(TASK_MAP.state_deviations.map((s) => [s.code, s]));
export const STATE_CODES = TASK_MAP.states.map((s) => s.code);
export const DRY_FUNDING_STATES = TASK_MAP.state_deviations.filter((s) => s.dry_funding).map((s) => s.code);

export const LOAN_TYPE_LABEL: Record<LoanType, string> = { purchase: "Purchase", rate_term: "Rate-and-term refi", cash_out: "Cash-out refi" };

export const ROLE_LABEL: Record<string, string> = {
  mlo: "MLO",
  processor: "Processor",
  underwriter: "Underwriter",
  closer: "Closer",
  funder: "Funder",
  compliance: "Compliance",
  notary_or_settlement_agent: "Notary or settlement agent",
  underwriter_or_mlo: "Underwriter or MLO",
  underwriter_or_closer: "Underwriter or closer",
};

export const GATE_LABEL: Record<GateType, string> = {
  regulatory: "Regulatory",
  agency_or_investor: "Agency or investor",
  contractual: "Contract",
  soft: "Target",
};

/**
 * How a state's authority may be described. Temporary authority states are never "licensed"
 * (spec caveat 5).
 */
export function authorityLabel(code: string): string {
  const s = STATE_BY_CODE.get(code);
  if (!s) return "Not an approved state";
  return s.authority === "licensed" ? "Licensed" : "Authorized (temporary authority)";
}
