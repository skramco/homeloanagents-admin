/**
 * "Work the loan": the loan data a person edits on the loan page and writes straight to Vesta,
 * and what the page shows about the application. Field names and enums are from Vesta's OpenAPI
 * spec (GET {api}/swagger, API 26.4). Safe to import in the browser: no Vesta calls here.
 *
 * A person's click is the OK for their own write (Mark, Dec 2026). Bots still write only through
 * plans a person approves (lib/tasks/plans.ts).
 */

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

export type FieldScope = "loan" | "property" | "borrower";
export type FieldType = "date" | "money" | "int" | "text" | "email" | "enum" | "bool";
export type WorkField = { key: string; label: string; scope: FieldScope; type: FieldType; options?: { value: string; label: string }[] };

const opts = (pairs: [string, string][]) => pairs.map(([value, label]) => ({ value, label }));

export const WORK_FIELDS: WorkField[] = [
  { key: "firstName", label: "First name", scope: "borrower", type: "text" },
  { key: "lastName", label: "Last name", scope: "borrower", type: "text" },
  { key: "emailAddress", label: "Email", scope: "borrower", type: "email" },
  { key: "dateOfBirth", label: "Date of birth", scope: "borrower", type: "date" },
  { key: "intentToOccupy", label: "Will live in the home", scope: "borrower", type: "bool", options: opts([["true", "Yes"], ["false", "No"]]) },
  {
    key: "citizenshipType",
    label: "Citizenship",
    scope: "borrower",
    type: "enum",
    options: opts([["USCitizen", "U.S. citizen"], ["PermanentResidentAlien", "Permanent resident"], ["NonPermanentResidentAlien", "Non-permanent resident"], ["NonResidentAlien", "Non-resident alien"]]),
  },
  { key: "estimatedValueAmount", label: "Estimated value", scope: "property", type: "money" },
  {
    key: "propertyType",
    label: "Property type",
    scope: "property",
    type: "enum",
    options: opts([["SingleFamily", "Single family"], ["Condominium", "Condo"], ["PlannedUnitDevelopment", "PUD"], ["TwoToFourUnitProperty", "2 to 4 units"], ["Cooperative", "Co-op"], ["ManufacturedHome", "Manufactured home"], ["Condotel", "Condotel"], ["MultiFamily", "Multifamily"], ["Land", "Land"]]),
  },
  { key: "numberOfUnits", label: "Number of units", scope: "property", type: "int" },
  {
    key: "intendedUsageType",
    label: "Occupancy",
    scope: "property",
    type: "enum",
    options: opts([["PrimaryResidence", "Primary residence"], ["SecondHome", "Second home"], ["Investment", "Investment"]]),
  },
  { key: "loanAmount", label: "Loan amount", scope: "loan", type: "money" },
  { key: "loanPurpose", label: "Purpose", scope: "loan", type: "enum", options: opts([["Purchase", "Purchase"], ["Refinance", "Refinance"]]) },
];

export const FIELD_BY_KEY = new Map(WORK_FIELDS.map((f) => [`${f.scope}.${f.key}`, f]));

export type WorkValue = string | number | boolean | null;

/** Checks and converts one typed-in value. Returns the value for Vesta, or an error. */
export function parseField(f: WorkField, raw: string): { ok: true; value: WorkValue } | { ok: false; error: string } {
  const v = raw.trim();
  if (!v) return { ok: true, value: null };
  switch (f.type) {
    case "date":
      return /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? { ok: true, value: v } : { ok: false, error: `${f.label}: use a date.` };
    case "money": {
      const n = Number(v.replace(/[$,\s]/g, ""));
      return Number.isFinite(n) && n >= 0 && n < 1e9 ? { ok: true, value: Math.round(n * 100) / 100 } : { ok: false, error: `${f.label}: use a dollar amount.` };
    }
    case "int": {
      const n = Number(v);
      return Number.isInteger(n) && n >= 1 && n <= 999 ? { ok: true, value: n } : { ok: false, error: `${f.label}: use a whole number.` };
    }
    case "email":
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) && v.length <= 200 ? { ok: true, value: v } : { ok: false, error: `${f.label}: use an email address.` };
    case "bool":
      return v === "true" || v === "false" ? { ok: true, value: v === "true" } : { ok: false, error: `${f.label}: pick Yes or No.` };
    case "enum":
      return f.options?.some((o) => o.value === v) ? { ok: true, value: v } : { ok: false, error: `${f.label}: pick one of the choices.` };
    default:
      return v.length <= 100 ? { ok: true, value: v } : { ok: false, error: `${f.label}: too long.` };
  }
}

/** Where a scope's fields are written in Vesta. */
export function patchPath(scope: FieldScope, vestaId: string, borrowerId: string | null): string | null {
  const id = encodeURIComponent(vestaId);
  if (scope === "loan") return `/loans/${id}`;
  if (scope === "property") return `/loans/${id}/subject-property`;
  return borrowerId ? `/loans/${id}/borrowers/${encodeURIComponent(borrowerId)}` : null;
}

export type IncomeRow = { id: string; label: string; monthly: number | null };
export type AppItem = { label: string; ok: boolean | null; note?: string };

export type WorkData = {
  vestaId: string;
  borrowerId: string | null;
  borrowerIds: string[];
  values: Record<string, string>;
  incomes: IncomeRow[];
  application: AppItem[];
  tridDate: string | null;
  econsent: string | null;
  /** Last 4 of the SSN on file, never the whole number. */
  ssnLast4: string | null;
  /** The property's street address in Vesta, for display. */
  address: string | null;
};

const s = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Reads what the work tab shows from the Vesta loan. */
export function readWorkData(vestaId: string, vLoan: Json | null): WorkData {
  const loan = vLoan ?? {};
  const b = Array.isArray(loan.borrowers) && isObj(loan.borrowers[0]) ? (loan.borrowers[0] as Json) : {};
  const prop = isObj(loan.subjectProperty) ? loan.subjectProperty : {};
  const values: Record<string, string> = {};
  for (const f of WORK_FIELDS) {
    const src = f.scope === "loan" ? loan : f.scope === "property" ? prop : b;
    const v = src[f.key];
    values[`${f.scope}.${f.key}`] = f.type === "date" ? s(v).slice(0, 10) : s(v);
  }
  const incomes: IncomeRow[] = (Array.isArray(loan.incomes) ? (loan.incomes as unknown[]) : []).filter(isObj).map((i) => {
    const employer = isObj(i.employer) ? s(i.employer.name) : "";
    const base = isObj(i.statedEmploymentBaseIncome) ? i.statedEmploymentBaseIncome : isObj(i.qualifiedEmploymentBaseIncome) ? i.qualifiedEmploymentBaseIncome : null;
    const amt = base ? n(base.amount) : n(i.monthlyAmount);
    const monthly = amt !== null && base && base.amountType === "Annual" ? Math.round(amt / 12) : amt;
    return { id: s(i.id), label: [s(i.incomeType) || "Income", employer].filter(Boolean).join(" · "), monthly };
  });
  const addr = isObj(prop.address) ? prop.address : {};
  const name = Boolean(s(b.firstName) && s(b.lastName));
  const ready = loan.allBorrowerHasRequiredInfoForDisclosure === true;
  const application: AppItem[] = [
    { label: "Borrower name", ok: name },
    { label: "Income", ok: incomes.length > 0 || (n(loan.totalMonthlyIncome) ?? 0) > 0 },
    { label: "SSN", ok: Boolean(s(b.taxIdentifier).replace(/\D/g, "")) || (ready ? true : false) },
    { label: "Property address", ok: Boolean(s(addr.line) || s(addr.fullStreetAddress)) },
    { label: "Estimated value", ok: (n(prop.estimatedValueAmount) ?? 0) > 0 },
    { label: "Loan amount", ok: (n(loan.loanAmount) ?? 0) > 0 },
  ];
  const econsent = isObj(b.econsent) ? s(b.econsent.status) || null : s(b.econsentStatus) || null;
  return {
    vestaId,
    borrowerId: s(b.id) || null,
    borrowerIds: (Array.isArray(loan.borrowers) ? (loan.borrowers as unknown[]) : []).filter(isObj).map((x) => s(x.id)).filter(Boolean),
    values,
    incomes,
    application,
    tridDate: s(loan.tridTriggeredDate).slice(0, 10) || null,
    econsent,
    ssnLast4: s(b.taxIdentifier).replace(/\D/g, "").slice(-4) || null,
    address: [s(addr.line) || s(addr.fullStreetAddress), s(addr.city), [s(addr.stateCode), s(addr.zipCode)].filter(Boolean).join(" ")].filter(Boolean).join(", ") || null,
  };
}

/** The body for a new employment income (stated monthly base pay), as Vesta's spec example has it. */
export function employmentIncomeBody(borrowerId: string, employer: string, monthly: number): Json {
  return {
    borrowerId,
    incomeType: "Employment",
    payType: "Salaried",
    employer: { employmentClassificationType: "Primary", status: "Current", name: employer },
    statedEmploymentBaseIncome: { amount: monthly, amountType: "Monthly" },
  };
}

export type JobKind = "aus" | "credit" | "disclosure-preview" | "disclosure-send" | "income" | "assets";

/** Where Vesta reports each kind of job: GET /loans/{loanId}/<path>/{jobId}. */
export const JOB_PATH: Record<JobKind, string> = { aus: "aus", credit: "credit", "disclosure-preview": "disclosures/preview", "disclosure-send": "disclosures/send", income: "income-verification/order", assets: "asset-verification/order" };
const JOB_NAME: Record<JobKind, string> = { aus: "AUS", credit: "Credit", "disclosure-preview": "The disclosure preview", "disclosure-send": "Sending the disclosures", income: "The income verification order", assets: "The asset verification order" };
const JOB_DONE: Record<JobKind, string> = {
  aus: "AUS finished. The findings are in Vesta, and the AUS task is marked done.",
  credit: "Credit is in. Scores and liabilities are on the borrower in Vesta, and the credit task is marked done.",
  "disclosure-preview": "The preview is ready. Open it and check it before you send.",
  "disclosure-send": "DocMagic sent the disclosures to the borrower. The Loan Estimate task is marked done.",
  income: "Order placed. The vendor contacts the borrower to connect payroll; results land on the loan in Vesta. Click Done once they're in.",
  assets: "Order placed. The vendor contacts the borrower to connect their accounts; the asset report lands on the loan in Vesta. Click Done once it's in.",
};
const JOB_LOGIN: Record<JobKind, string> = { aus: "AUS", credit: "credit vendor", "disclosure-preview": "DocMagic", "disclosure-send": "DocMagic", income: "vendor", assets: "vendor" };

/** A Vesta job's state in plain words (AUS run or credit pull). Vesta's errors are passed through as they are. */
export function jobText(kind: JobKind, job: unknown): { done: boolean; ok: boolean; text: string } {
  const j = isObj(job) ? job : {};
  const status = s(j.jobStatus);
  const errors = Array.isArray(j.errors) ? j.errors.map((e) => s(e)).filter(Boolean) : [];
  // Income and asset orders report each vendor request's problem on its own result.
  for (const r of Array.isArray(j.results) ? j.results.filter(isObj) : []) {
    if (s(r.errorMessage)) errors.push(s(r.errorMessage));
    if (Array.isArray(r.missingFields) && r.missingFields.length) errors.push(`missing: ${r.missingFields.map((f) => s(f)).join(", ")}`);
  }
  const name = JOB_NAME[kind];
  if (status === "Completed") return { done: true, ok: true, text: JOB_DONE[kind] };
  if (status === "Failed") {
    const why = errors.map((e) => (/not authenticated|failed to authenticate/i.test(e) ? `${e} (the ${JOB_LOGIN[kind]} login for this Vesta user isn't set up)` : e));
    return { done: true, ok: false, text: `${name} failed: ${why.join(" · ") || "no reason given"}` };
  }
  return { done: false, ok: true, text: `${name} is still running…` };
}

/** Kept for the AUS tests and callers. */
export const ausJobText = (job: unknown) => jobText("aus", job);

/** The body for a new tri-merge credit pull through Factual Data, UFF's credit vendor (Mark, Dec 2026). */
export function creditPullBody(borrowerIds: string[], pullType: "Hard" | "Soft", consent: "Verbal" | "Written" | "Electronic"): Json {
  return {
    actionType: "PullNew",
    pullType,
    requestType: borrowerIds.length > 1 ? "Joint" : "Individual",
    borrowers: borrowerIds.map((borrowerId) => ({ borrowerId, consentType: consent })),
    pullEquifax: true,
    pullExperian: true,
    pullTransUnion: true,
    selectedCreditProvider: CREDIT_PROVIDER,
  };
}

export const CREDIT_PROVIDER = "FactualData";

export const AUS_ENGINES = opts([["FannieMaeDesktopUnderwriter", "Fannie Mae DU"], ["FreddieMacLoanProductAdvisor", "Freddie Mac LPA"]]);
