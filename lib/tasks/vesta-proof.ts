/**
 * The Vesta field that proves each task is done (Mark, 2026-12-16: "each task should correlate to a
 * data field in Vesta that would cause it to be completed... tasks should auto-signoff when data in
 * Vesta is updated, but we can also update the data directly from the admin portal").
 *
 * When the field has a value, the task closes by itself. Where Vesta lets the API write the field
 * (writable: true, checked against Vesta's own OpenAPI spec at {api}/swagger, version 26.4), the task
 * shows the field and saving it writes to Vesta, which closes the task. Read-only fields are filled
 * by Vesta itself when the work happens there (an order placed, a package sent).
 *
 * Dates already read into the loan facts (facts.ts setDate + engine EVIDENCE) keep working; this map
 * adds the rest. Browser-safe and pure.
 */

import { findDelivery } from "./delivery";

export type ProofScope = "loan" | "property" | "product" | "delivery";

export type ProofField = {
  scope: ProofScope;
  /** The field on the Vesta loan (scope loan), its subjectProperty (property) or loanProduct (product); for delivery, the deliveryType. */
  key: string;
  label: string;
  /** Vesta accepts this field on PATCH, so it can be filled from the task. */
  writable?: boolean;
  /** Vesta stores a date-time here, so a date is sent as midday Pacific. */
  time?: boolean;
};

const loan = (key: string, label: string, writable = false, time = false): ProofField => ({ scope: "loan", key, label, writable, ...(time ? { time } : {}) });
const prop = (key: string, label: string, writable = false, time = false): ProofField => ({ scope: "property", key, label, writable, ...(time ? { time } : {}) });
const sent = (key: string, label: string): ProofField => ({ scope: "delivery", key, label });

export const PROOF: Record<string, ProofField> = {
  "SU-10": loan("purchaseContractDate", "Purchase contract date", true),
  "SU-11": loan("closingDateEstimate", "Estimated closing date (from the contract)", true),
  "DS-03": loan("firstLoanEstimateDeliverySentDate", "Loan Estimate sent"),
  "DS-04": sent("SSPL", "Service provider list sent"),
  "DS-05": loan("homeLoanToolkitInitialSentDate", "Home Loan Toolkit sent"),
  "DS-06": loan("homeCounselingDisclosureInitialSentDate", "Counseling list sent"),
  "DS-07": loan("appraisalDisclosureInitialSentDate", "Valuation notice sent"),
  "DS-09": loan("affiliatedBusinessDisclosureInitialSentDate", "Affiliated business disclosure sent"),
  "DS-10": sent("Form4506C", "4506-C sent"),
  "DS-11": loan("intentToProceedDate", "Intent to proceed date", true),
  "DS-12": loan("earliestAllowedClosingDate", "Earliest closing date (Vesta)"),
  "DS-17": loan("adverseActionInitialSentDate", "Adverse action notice sent"),
  "PR-02": prop("titleOrderedDate", "Title ordered date", true, true),
  "PR-04": prop("floodProductCertifyDate", "Flood cert date", true),
  "PR-05": prop("appraisalOrderedDate", "Appraisal ordered"),
  "PR-07": prop("appraisalScheduledDate", "Appraisal inspection scheduled"),
  "PR-20": loan("homeOwnersInsuranceReceived", "Homeowners insurance received", true),
  "PR-23": loan("floodNoticeInitialSentDate", "Flood notice sent"),
  "PR-40": loan("submittedToUnderwritingDate", "Submitted to underwriting", true),
  "UW-04": loan("latestLoanDecisionDate", "Underwriting decision"),
  "UW-05": prop("appraisalReceivedDate", "Appraisal received"),
  "UW-07": loan("appraisalInitialSentDate", "Appraisal copy sent"),
  "UW-11": loan("pmiOrderCompletedAt", "MI certificate ordered", true, true),
  "CN-07": prop("titleClearedToCloseDate", "Title cleared to close", true),
  "CT-01": loan("clearedToCloseDate", "Clear to close"),
  "CT-08": loan("firstClosingDisclosureDeliverySentDate", "Closing Disclosure sent"),
  "CT-13": loan("homeOwnersInsuranceReceived", "Homeowners insurance received", true),
  "CL-01": loan("closingPackageSentDate", "Closing package sent"),
  "CL-05": loan("executedClosingPackageReceivedDate", "Signed closing package received", true),
  "FN-02": loan("fundedDate", "Funded date", true),
  "FN-03": loan("fundedDate", "Funded date", true),
  "FN-08": prop("subjectMortgageRecordedDate", "Mortgage recorded date", true),
  "PC-01": loan("mersRegisteredDate", "MERS registered date", true),
  "PC-02": loan("custodianNoteReceivedDate", "Note received by custodian", true, true),
  "PC-03": loan("shippedToWarehouseDate", "Shipped to warehouse"),
  "PC-04": loan("recordedMortgageReceivedDate", "Recorded mortgage received", true),
  "PC-05": prop("titlePolicyReceivedDate", "Final title policy received", true),
  "PC-06": loan("investorShipmentDate", "Shipped to investor", true),
  "PC-07": loan("servicingTransferEffectiveDate", "Servicing transfer date", true),
  "IL-01": loan("ilapldSubmissionDate", "APLD submitted", true),
  "TX-03": loan("initialTexas12DayNoticeSentDate", "Texas 12-day notice sent"),
};

/**
 * Documents that go out in the initial disclosure package (DS-03). They aren't separate jobs:
 * they show inside the disclosure task and close when Vesta records each delivery.
 */
export const PACKAGE_OF: Record<string, string> = {
  "DS-04": "DS-03",
  "DS-05": "DS-03",
  "DS-06": "DS-03",
  "DS-07": "DS-03",
  "DS-08": "DS-03",
  "DS-09": "DS-03",
  "DS-10": "DS-03",
  "CA-01": "DS-03",
  "CA-02": "DS-03",
  "TX-01": "DS-03",
};

export const packageItems = (parentId: string) => Object.keys(PACKAGE_OF).filter((id) => PACKAGE_OF[id] === parentId);

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** A date-ish or yes value in a field, as YYYY-MM-DD (or "yes" for a true flag), or null. */
function present(v: unknown): string | null {
  if (v === true) return "yes";
  if (typeof v !== "string" || !v.trim()) return null;
  const m = /^\d{4}-\d{2}-\d{2}/.exec(v.trim());
  return m ? m[0] : null;
}

export function proofValue(vLoan: unknown, f: ProofField): string | null {
  if (!isObj(vLoan)) return null;
  if (f.scope === "delivery") {
    const d = findDelivery(vLoan, [f.key]);
    return d.found ? d.sentAt.slice(0, 10) : null;
  }
  const src = f.scope === "loan" ? vLoan : f.scope === "property" ? vLoan.subjectProperty : vLoan.loanProduct;
  return isObj(src) ? present(src[f.key]) : null;
}

/** Every task whose Vesta field is filled: task id → { label, date }. */
export function readProof(vLoan: unknown): Record<string, { label: string; date: string }> {
  const out: Record<string, { label: string; date: string }> = {};
  for (const [id, f] of Object.entries(PROOF)) {
    const v = proofValue(vLoan, f);
    if (v) out[id] = { label: f.label, date: v === "yes" ? new Date().toISOString().slice(0, 10) : v };
  }
  return out;
}

/** PATCH path and body that set this field on the Vesta loan, or null when it can't be written. */
export function proofPatch(f: ProofField, vestaId: string, date: string): { path: string; body: Json } | null {
  if (!f.writable || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const id = encodeURIComponent(vestaId);
  const value = f.time ? `${date}T20:00:00Z` : date;
  if (f.scope === "loan") return { path: `/loans/${id}`, body: { [f.key]: value } };
  if (f.scope === "property") return { path: `/loans/${id}/subject-property`, body: { [f.key]: value } };
  return null;
}
