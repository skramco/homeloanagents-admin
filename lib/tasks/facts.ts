/**
 * Loan facts the task engine reads: loan type, state, occupancy, the dates that anchor and
 * prove tasks, and the yes/no facts named by task triggers. Read from the Vesta loan, then
 * overlaid with anything a person confirmed in the admin.
 *
 * Vesta field names come from Vesta's OpenAPI spec (pro-api SK.Pro.Integrations.LOS/Vesta).
 */

import { readProof } from "./vesta-proof";
import type { LoanType } from "./map";

export type Occupancy = "primary" | "second_home" | "investment";

/** Every date key the engine knows. Values are YYYY-MM-DD. */
export const DATE_LABELS = {
  file_created_at: "Loan file created",
  application_date: "Application date",
  le_delivered_at: "Initial LE delivered",
  le_received_at: "Initial LE received",
  le_latest_sent_at: "Latest LE sent",
  intent_to_proceed_at: "Intent to proceed",
  lock_date: "Rate locked",
  lock_expires_at: "Lock expires",
  changed_circumstance_at: "Changed circumstance known",
  credit_consent_at: "Credit consent",
  econsent_at: "E-SIGN consent",
  title_ordered_at: "Title ordered",
  title_commitment_at: "Title commitment received",
  flood_cert_at: "Flood certification",
  flood_notice_at: "Flood notice sent",
  appraisal_ordered_at: "Appraisal ordered",
  appraisal_scheduled_at: "Appraisal inspection scheduled",
  appraisal_received_at: "Appraisal received",
  appraisal_effective_date: "Appraisal effective date",
  appraisal_copy_sent_at: "Appraisal copy sent",
  toolkit_sent_at: "Home Loan Toolkit sent",
  counseling_list_sent_at: "Counseling list sent",
  valuation_notice_sent_at: "Right to appraisal copy notice sent",
  adverse_action_sent_at: "Adverse action or incompleteness notice sent",
  submitted_to_uw_at: "Submitted to underwriting",
  conditional_approval_date: "Loan decision",
  cleared_to_close_at: "Cleared to close",
  cd_delivered_at: "Initial CD delivered",
  cd_received_at: "Initial CD received",
  closing_docs_drawn_date: "Closing package sent",
  executed_package_at: "Signed package received",
  closing_date: "Closing (signing)",
  funding_date: "Funding",
  rescission_expires_at: "Rescission expires",
  texas_notice_date: "Texas 12-day notice sent",
  oldest_doc_date: "Oldest income, asset or credit document",
  payoff_good_through: "Payoff good through",
  title_policy_received_at: "Final title policy received",
  mers_registered_at: "MERS registration",
  warehouse_shipped_at: "Shipped to warehouse",
  mortgage_recorded_at: "Security instrument recorded",
  investor_shipped_at: "Shipped to investor",
  servicing_transfer_date: "Servicing transfer effective",
  first_payment_date: "First payment due",
  contract_change_at: "Contract change agreed",
  rescission_notice_at: "Rescission notice received",
  vesta_earliest_closing: "Earliest closing (Vesta)",
} as const;
export type DateKey = keyof typeof DATE_LABELS;

/** Plain-language questions for trigger facts, shown when a fact needs confirming. */
export const FACT_LABELS: Record<string, string> = {
  homestead: "Is the property the borrower's homestead?",
  property_is_condo: "Is the property a condo?",
  property_has_hoa: "Does the property have an HOA?",
  property_in_sfha: "Is the property in a special flood hazard area?",
  title_held_in_trust: "Will title be held in a trust?",
  power_of_attorney_used: "Is anyone signing with a power of attorney?",
  borrower_self_employed: "Is any borrower self-employed?",
  gift_funds_used: "Are gift funds being used?",
  large_deposits_present: "Are there large deposits to source?",
  credit_items_need_explanation: "Do credit items need a letter of explanation?",
  vor_required: "Is a verification of rent required?",
  borrower_married_and_spouse_not_on_loan: "Is a borrower married to someone who isn't on the loan?",
  non_titled_spouse: "Is there a spouse who isn't on title?",
  non_owner_spouse: "Is there a non-owner spouse?",
  second_lien_subordinating: "Is a second lien staying and subordinating?",
  survey_required: "Does title or the state require a survey?",
  debts_paid_at_closing: "Are debts being paid off at closing?",
  fraud_alerts_present: "Does the fraud report have alerts to clear?",
  loan_is_hpml: "Is this a higher-priced mortgage loan (HPML)?",
  appraised_value_low: "Did the appraisal come in low?",
  ltv_over_80: "Is the LTV over 80%?",
  mi_required: "Is mortgage insurance required?",
  lox_needed: "Are letters of explanation needed?",
  appraisal_subject_to_or_aged: "Is the appraisal subject-to, or over 4 months old at the note date?",
  contract_amendment_needed: "Is a contract amendment needed?",
  title_requirements_open: "Are title requirements still open?",
  rescission_exercised: "Did the borrower rescind?",
  post_closing_change: "Did amounts change after closing?",
  negotiated_in_covered_language: "Was the loan negotiated mainly in Spanish, Chinese, Tagalog, Vietnamese or Korean?",
  high_fire_risk_or_insurance_hard_to_place: "Is the property high fire risk, or insurance hard to place?",
  older_home_or_insurer_requires: "Is it an older home, or does the insurer require an inspection?",
  property_in_cook_kane_peoria_will: "Is the property in Cook, Kane, Peoria or Will county?",
  counseling_required: "Is counseling required under the Illinois APLD?",
  attorney_title_opinion_used: "Is an attorney title opinion being used?",
  refi_pays_loan_made_within_60_months: "Does the refi pay off a loan made within 60 months?",
  borrower_elects_homestead: "Does the borrower elect homestead?",
  property_in_washington_county: "Is the property in Washington County?",
  title_requires_abstract: "Does title require an abstract?",
  refinancing_existing_tx_home_equity_loan: "Is this refinancing an existing Texas home equity loan?",
  loan_governed_by_wisconsin_consumer_act: "Is the loan governed by the Wisconsin Consumer Act?",
};

/**
 * Facts that describe something that may happen later (a rescission, a low value, a contract
 * change). They count as "no" until someone says yes, instead of asking up front.
 */
export const ONLY_IF_IT_HAPPENS = new Set([
  "rescission_exercised",
  "post_closing_change",
  "contract_amendment_needed",
  "appraised_value_low",
  "lox_needed",
  "title_requirements_open",
  "appraisal_subject_to_or_aged",
  "fraud_alerts_present",
  "credit_items_need_explanation",
]);

export type LoanFacts = {
  loanType: LoanType | null;
  state: string | null;
  occupancy: Occupancy | null;
  county: string | null;
  dates: Partial<Record<DateKey, string>>;
  /** Dates that are estimates (for example a scheduled closing that hasn't happened). */
  projected: Partial<Record<DateKey, boolean>>;
  flags: Record<string, boolean | null>;
  /** Where each value came from, for display: "vesta", "pipeline", "derived" or a person's name. */
  from: Record<string, string>;
  /** Tasks whose proof field is filled on the Vesta loan (vesta-proof.ts): task id → label and date. */
  proof?: Record<string, { label: string; date: string }>;
};

export const emptyFacts = (): LoanFacts => ({ loanType: null, state: null, occupancy: null, county: null, dates: {}, projected: {}, flags: {}, from: {} });

/** What a person set by hand, stored per loan and laid over the Vesta facts. */
export type FactOverrides = {
  loanType?: LoanType | null;
  state?: string | null;
  occupancy?: Occupancy | null;
  dates?: Partial<Record<DateKey, string | null>>;
  flags?: Record<string, boolean | null>;
  by?: Record<string, string>;
};

export function applyOverrides(base: LoanFacts, o: FactOverrides | null | undefined): LoanFacts {
  if (!o) return base;
  const f: LoanFacts = { ...base, dates: { ...base.dates }, projected: { ...base.projected }, flags: { ...base.flags }, from: { ...base.from } };
  const who = (k: string) => o.by?.[k] ?? "admin";
  if (o.loanType !== undefined) { f.loanType = o.loanType; f.from.loanType = who("loanType"); }
  if (o.state !== undefined) { f.state = o.state; f.from.state = who("state"); }
  if (o.occupancy !== undefined) { f.occupancy = o.occupancy; f.from.occupancy = who("occupancy"); }
  for (const [k, v] of Object.entries(o.dates ?? {}) as [DateKey, string | null][]) {
    if (v) { f.dates[k] = v; f.projected[k] = false; } else delete f.dates[k];
    f.from[`date:${k}`] = who(`date:${k}`);
  }
  for (const [k, v] of Object.entries(o.flags ?? {})) {
    f.flags[k] = v;
    f.from[`flag:${k}`] = who(`flag:${k}`);
  }
  return f;
}

// ── reading Vesta ──

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const get = (o: unknown, ...path: string[]): unknown => path.reduce<unknown>((acc, k) => (isObj(acc) ? acc[k] : undefined), o);
const day = (v: unknown): string | null => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function loanTypeFrom(purpose: unknown, cashOut: unknown): LoanType | null {
  const p = String(purpose ?? "").toLowerCase();
  if (!p) return null;
  if (p.includes("purchase")) return "purchase";
  if (p.includes("cash")) return "cash_out";
  if (p.includes("refi")) return String(cashOut ?? "").toLowerCase() === "cashout" ? "cash_out" : "rate_term";
  return null;
}

export function occupancyFrom(v: unknown): Occupancy | null {
  const s = String(v ?? "").toLowerCase().replace(/[^a-z]/g, "");
  if (s.startsWith("primary")) return "primary";
  if (s.startsWith("second")) return "second_home";
  if (s.startsWith("invest")) return "investment";
  return null;
}

/** Facts from a full Vesta loan (GET /loans/{id}). */
export function factsFromVestaLoan(loan: Json): LoanFacts {
  const f = emptyFacts();
  f.proof = readProof(loan);
  const prop = get(loan, "subjectProperty");
  const product = get(loan, "loanProduct");
  const borrowers = Array.isArray(loan.borrowers) ? (loan.borrowers as Json[]) : [];
  const setDate = (k: DateKey, v: unknown, projected = false) => {
    const d = day(v);
    if (!d) return;
    f.dates[k] = d;
    f.from[`date:${k}`] = "vesta";
    if (projected) f.projected[k] = true;
  };

  f.loanType = loanTypeFrom(loan.loanPurpose, loan.refinanceCashOutDeterminationType);
  const st = get(prop, "address", "stateCode") ?? get(prop, "address", "state");
  f.state = typeof st === "string" && st.trim() ? st.trim().toUpperCase().slice(0, 2) : null;
  f.occupancy = occupancyFrom(get(prop, "intendedUsageType"));
  const county = get(prop, "address", "county");
  f.county = typeof county === "string" ? county : null;
  for (const k of ["loanType", "state", "occupancy"]) f.from[k] = "vesta";

  setDate("file_created_at", loan.fileCreatedDate ?? loan.createdAt);
  // Retail loans: Vesta sets the TRID-triggered date once all six application items are in.
  // loanApplicationDate is only for wholesale and correspondent loans (Vesta's spec).
  setDate("application_date", loan.loanApplicationDate ?? loan.tridTriggeredDate);
  setDate("le_delivered_at", loan.firstLoanEstimateDeliverySentDate);
  setDate("le_received_at", loan.initialLoanEstimateReceivedDate);
  setDate("le_latest_sent_at", loan.latestLoanEstimateDeliverySentDate);
  setDate("intent_to_proceed_at", loan.intentToProceedDate);
  setDate("lock_date", get(product, "rateLockedDate"));
  setDate("lock_expires_at", get(product, "rateLockExpiresDate"));
  setDate("changed_circumstance_at", loan.changeInCircumstancesTriggerDate);
  setDate("credit_consent_at", loan.latestCreditConsentDateAcrossAllBorrowers);
  setDate("title_ordered_at", get(prop, "titleOrderedDate"));
  setDate("title_commitment_at", get(prop, "titleCommitmentReceivedDate"));
  setDate("flood_cert_at", get(prop, "floodProductCertifyDate"));
  setDate("flood_notice_at", loan.floodNoticeInitialSentDate);
  setDate("appraisal_ordered_at", get(prop, "appraisalOrderedDate"));
  setDate("appraisal_scheduled_at", get(prop, "appraisalScheduledDate"));
  setDate("appraisal_received_at", get(prop, "appraisalReceivedDate"));
  setDate("appraisal_effective_date", get(prop, "appraisalEffectiveDate"));
  setDate("appraisal_copy_sent_at", loan.appraisalInitialSentDate);
  setDate("toolkit_sent_at", loan.homeLoanToolkitInitialSentDate);
  setDate("counseling_list_sent_at", loan.homeCounselingDisclosureInitialSentDate);
  setDate("valuation_notice_sent_at", loan.appraisalDisclosureInitialSentDate);
  setDate("adverse_action_sent_at", loan.adverseActionInitialSentDate ?? loan.noticeOfIncompletenessInitialSentDate);
  setDate("submitted_to_uw_at", loan.submittedToUnderwritingDate);
  setDate("conditional_approval_date", loan.latestLoanDecisionDate);
  setDate("cleared_to_close_at", loan.clearedToCloseDate);
  setDate("cd_delivered_at", loan.firstClosingDisclosureDeliverySentDate);
  setDate("closing_docs_drawn_date", loan.closingPackageSentDate);
  setDate("executed_package_at", loan.executedClosingPackageReceivedDate);
  if (day(loan.closingDate)) setDate("closing_date", loan.closingDate, !day(loan.executedClosingPackageReceivedDate));
  else setDate("closing_date", loan.closingDateEstimate, true);
  if (day(loan.fundedDate)) setDate("funding_date", loan.fundedDate);
  else setDate("funding_date", loan.disbursementDate, true);
  setDate("rescission_expires_at", loan.rescissionDate);
  setDate("texas_notice_date", loan.initialTexas12DayNoticeSentDate);
  setDate("title_policy_received_at", get(prop, "titlePolicyReceivedDate"));
  setDate("mers_registered_at", loan.mersRegisteredDate);
  setDate("warehouse_shipped_at", loan.shippedToWarehouseDate);
  setDate("mortgage_recorded_at", get(prop, "subjectMortgageRecordedDate"));
  setDate("investor_shipped_at", loan.investorShipmentDate);
  setDate("servicing_transfer_date", loan.servicingTransferEffectiveDate);
  setDate("first_payment_date", loan.scheduledFirstPaymentDate);
  setDate("vesta_earliest_closing", loan.earliestAllowedClosingDate);
  for (const [k, v] of Object.entries(flagsFromVesta(loan, f))) {
    if (v === null) continue;
    f.flags[k] = v;
    f.from[`flag:${k}`] = "vesta";
  }
  const econsent = borrowers.map((b) => (String(b.econsentStatus ?? "").toLowerCase().includes("accept") ? day(b.econsentCapturedOn) ?? "" : null));
  if (borrowers.length && econsent.every((d) => d)) setDate("econsent_at", econsent.sort().pop());

  const flag = (k: string, v: boolean | null) => {
    if (v === null) return;
    f.flags[k] = v;
    f.from[`flag:${k}`] = "vesta";
  };
  const ptype = String(get(prop, "propertyType") ?? "");
  const legal = String(get(prop, "projectDetails", "projectLegalStructureType") ?? "");
  if (ptype) flag("property_is_condo", /condo/i.test(ptype) || /condo/i.test(legal));
  const hoa = num(get(prop, "hoaDuesMonthlyPayment")) ?? num(loan.hoaDuesMonthlyPayment);
  if (hoa !== null && hoa > 0) flag("property_has_hoa", true);
  const sfha = get(prop, "specialFloodHazardAreaIndicator");
  if (typeof sfha === "boolean") flag("property_in_sfha", sfha);
  if (borrowers.length) {
    flag("power_of_attorney_used", borrowers.some((b) => b.usingPowerOfAttorneyIndicator === true));
    const married = borrowers.filter((b) => /^married$/i.test(String(b.maritalStatus ?? "")));
    if (borrowers.every((b) => b.maritalStatus)) {
      const spouseOff = married.some((b) => b.spouseIsCoBorrowerIndicator !== true && b.borrowerHasCoBorrowingSpouse !== true);
      flag("borrower_married_and_spouse_not_on_loan", spouseOff);
    }
  }
  const vesting = String(get(prop, "proposedMannerInWhichTitleIsHeld") ?? "");
  if (vesting) flag("title_held_in_trust", /trust/i.test(vesting));
  const ltv = num(loan.loanToValueRatio);
  if (ltv !== null) flag("ltv_over_80", ltv > 80);
  const value = num(get(prop, "actualValueAmount"));
  const price = num(loan.salesContractPurchasePrice);
  if (value !== null && price !== null && f.loanType === "purchase") flag("appraised_value_low", value < price);
  return f;
}

/** Raw pipeline-view dates (lib/vesta/pipeline.ts), for a quick checklist without a full loan fetch. */
export type PipelineFacts = {
  purpose?: string | null;
  cashOut?: string | null;
  state?: string | null;
  occupancy?: string | null;
  applicationDate?: string | null;
  leSent?: string | null;
  cdSent?: string | null;
  lockDate?: string | null;
  lockExpires?: string | null;
  closing?: string | null;
  funded?: string | null;
  clearedToClose?: string | null;
  submittedToUw?: string | null;
};

export function factsFromPipeline(p: PipelineFacts): LoanFacts {
  const f = emptyFacts();
  f.loanType = loanTypeFrom(p.purpose, /cash/i.test(`${p.purpose ?? ""} ${p.cashOut ?? ""}`) && !/limited|no or/i.test(p.cashOut ?? "") ? "CashOut" : null);
  f.state = p.state && /^[A-Za-z]{2}$/.test(p.state) ? p.state.toUpperCase() : null;
  f.occupancy = occupancyFrom(p.occupancy);
  for (const k of ["loanType", "state", "occupancy"]) f.from[k] = "pipeline";
  const set = (k: DateKey, v: string | null | undefined, projected = false) => {
    const d = day(v);
    if (!d) return;
    f.dates[k] = d;
    f.from[`date:${k}`] = "pipeline";
    if (projected) f.projected[k] = true;
  };
  set("application_date", p.applicationDate);
  set("le_delivered_at", p.leSent);
  set("cd_delivered_at", p.cdSent);
  set("lock_date", p.lockDate);
  set("lock_expires_at", p.lockExpires);
  set("closing_date", p.closing, true);
  set("funding_date", p.funded);
  set("cleared_to_close_at", p.clearedToClose);
  set("submitted_to_uw_at", p.submittedToUw);
  return f;
}

/** Counties where Illinois' APLD applies (IL-01 to IL-03). */
const APLD_COUNTIES = ["cook", "kane", "peoria", "will"];
const countyName = (c: string | null) => (c ?? "").toLowerCase().replace(/\s+county$/, "").trim();

/**
 * Yes/no facts Vesta's loan record already answers, so nobody is asked. null when Vesta doesn't
 * say (an empty list proves nothing, so "no" is only set when the list has entries).
 */
export function flagsFromVesta(loan: Json, f: Pick<LoanFacts, "state" | "county">): Record<string, boolean | null> {
  const prop = get(loan, "subjectProperty");
  const borrowers = Array.isArray(loan.borrowers) ? (loan.borrowers as Json[]) : [];
  const list = (v: unknown) => (Array.isArray(v) ? (v as Json[]) : []);
  const incomes = [...list(loan.incomes), ...borrowers.flatMap((b) => list(b.incomes))];
  const assets = [...list(loan.assets), ...borrowers.flatMap((b) => list(b.assets))];
  const county = countyName(f.county);
  const ptype = get(prop, "propertyType");
  const ltv = typeof loan.loanToValueRatio === "number" && loan.loanToValueRatio > 0 ? (loan.loanToValueRatio <= 1.5 ? loan.loanToValueRatio * 100 : loan.loanToValueRatio) : null;
  const hoaListed = list(loan.homeOwnersAssociations).length > 0 || (typeof loan.hoaDuesMonthlyPayment === "number" && loan.hoaDuesMonthlyPayment > 0);
  const poa = borrowers.map((b) => b.usingPowerOfAttorneyIndicator);
  const sfha = get(prop, "specialFloodHazardAreaIndicator");
  return {
    property_in_cook_kane_peoria_will: f.state === "IL" && county ? APLD_COUNTIES.includes(county) : null,
    property_in_washington_county: f.state === "OR" && county ? county === "washington" : null,
    property_is_condo: typeof ptype === "string" ? /^condo/i.test(ptype) : null,
    property_has_hoa: hoaListed || (typeof ptype === "string" && /^(condo|plannedunit)/i.test(ptype)) ? true : null,
    property_in_sfha: typeof sfha === "boolean" ? sfha : null,
    borrower_self_employed: incomes.length ? incomes.some((i) => /^selfemployment$/i.test(String(i.incomeType ?? ""))) : null,
    gift_funds_used: assets.some((a) => /^(giftofcash|grant)$/i.test(String(a.assetType ?? ""))) ? true : null,
    ltv_over_80: ltv === null ? null : ltv > 80,
    power_of_attorney_used: poa.some((v) => v === true) ? true : poa.length && poa.every((v) => v === false) ? false : null,
  };
}

// ── triggers ──

export type TriggerResult = { value: boolean | null; unknown: string[] };

/** Derived facts the triggers use that aren't stored as flags. */
function derived(f: LoanFacts, key: string): boolean | null | undefined {
  const refi = f.loanType === "rate_term" || f.loanType === "cash_out";
  switch (key) {
    case "purchase":
    case "rate_term":
    case "cash_out":
      return f.loanType ? f.loanType === key : null;
    case "primary_residence_refi":
      if (!f.loanType) return null;
      if (!refi) return false;
      return f.occupancy ? f.occupancy === "primary" : null;
    case "homestead":
      // A borrower's primary residence is their homestead unless someone says otherwise.
      if (f.flags.homestead !== undefined) return f.flags.homestead;
      return f.occupancy ? f.occupancy === "primary" : null;
    case "mi_required":
      if (f.flags.mi_required !== undefined) return f.flags.mi_required;
      return f.flags.ltv_over_80 ?? null;
    case "non_titled_spouse":
    case "non_owner_spouse":
      if (f.flags[key] !== undefined) return f.flags[key];
      return f.flags.borrower_married_and_spouse_not_on_loan ?? null;
    default:
      return undefined;
  }
}

/**
 * Evaluates a trigger such as "homestead and cash_out". A fact nobody has answered yet is
 * unknown (the task shows as "to confirm"), except facts that only matter if something
 * happens, which count as no.
 */
export function evaluateTrigger(trigger: string | null, f: LoanFacts): TriggerResult {
  if (!trigger) return { value: true, unknown: [] };
  if (/^always\b/i.test(trigger.trim())) return { value: true, unknown: [] };
  const parts = trigger.split(/\s+and\s+/).map((s) => s.trim()).filter(Boolean);
  const unknown: string[] = [];
  let all = true;
  for (const p of parts) {
    const d = derived(f, p);
    const v = d !== undefined ? d : p in f.flags ? f.flags[p] : ONLY_IF_IT_HAPPENS.has(p) ? false : null;
    if (v === false) return { value: false, unknown: [] };
    if (v === null) { unknown.push(p); all = false; }
  }
  return all ? { value: true, unknown: [] } : { value: null, unknown };
}
