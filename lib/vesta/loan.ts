/**
 * Full Vesta loan detail for the loan file page.
 *
 * Endpoints and field names come from Vesta's OpenAPI spec (v26.3, kept in pro-api at
 * SK.Pro.Integrations.LOS/Vesta/vesta-openapi.json):
 *   GET /loans/{loanId}                       -> Loan
 *   GET /loans/{loanId}/objective-conditions  -> ObjectiveCondition[]
 *   GET /loans/{loanId}/documents             -> DocumentMetadata[]
 * Each call fails on its own, so one error doesn't hide the rest.
 */

import type { VestaEnv } from "./config";
import type { Condition } from "../types";
import { vestaFetch } from "./config";

type Json = Record<string, unknown>;

export type DetailRow = { label: string; value: string };
export type DetailSection = { title: string; rows: DetailRow[] };
export type BorrowerCard = { name: string; rows: DetailRow[] };
export type VestaNote = { id: string; text: string; by: string | null; at: string | null; conditionId: string | null; taskId: string | null };
/** One Vesta condition with everything a processor needs to work it from the admin. */
export type ConditionCard = {
  id: string;
  taskId: string | null;
  name: string;
  objective: string | null;
  /** Vesta's own status words, e.g. Ready, NotReadyToApprove, ReadyToApprove, Approved. */
  vestaStatus: string;
  conditionStatus: string | null;
  category: string;
  timing: string;
  severity: string | null;
  source: string | null;
  type: string | null;
  forWhom: string | null;
  instructions: string | null;
  borrowerMessage: string | null;
  requiredDocs: string[];
  attachedDocs: { name: string; status: string; uploaded: string }[];
  atFault: string[];
  readySince: string | null;
  completedAt: string | null;
  completedBy: string | null;
  cancelled: boolean;
  cancelReason: string | null;
  notes: VestaNote[];
  link: { name: string; url: string } | null;
};
export type VestaCondition = Condition & { category: string; timing: string; message: string | null };
export type VestaDocument = { name: string; status: string; uploaded: string; expired: boolean };

/** Values used to fill gaps in the loan file header when the pipeline view lacks those columns. */
export type Headline = { name?: string; state?: string; purpose?: string; amount?: string; program?: string; lock?: string; closing?: string };

export type VestaLoanDetail = {
  headline: Headline;
  sections: DetailSection[];
  borrowers: BorrowerCard[];
  conditions: VestaCondition[];
  documents: VestaDocument[];
  stages: { name: string; started: string }[];
  /** Every non-empty field on the loan, flattened to path = value (sensitive fields removed). */
  allFields: DetailRow[];
  errors: string[];
  /** The full Vesta loan, server-side only (for the task engine). Strip before passing to the browser. */
  raw?: Json | null;
  /** Every condition with its full detail, cancelled ones included (Conditions tab). */
  conditionCards: ConditionCard[];
  /** Notes on the Vesta loan, newest first. */
  notes: VestaNote[];
  /** The conditions as Vesta sent them, server-side only (saved for the draft builder). Strip before passing to the browser. */
  rawConditions?: unknown[] | null;
};

// Never shown, even though the processors can see them in Vesta.
const SENSITIVE = /ssn|socialsecurity|taxpayeridentifier|taxidentif|dateofbirth|accountnumber|routingnumber|password|ipaddress|caivrs|^token|secret/i;
// Bookkeeping noise in the flattened view.
const NOISE = /metadata$|ids$|refs$|^\$action$|^computedFields$|^customFields$/i;

// ── formatting ──

const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const get = (o: unknown, ...path: string[]): unknown => path.reduce<unknown>((acc, k) => (isObj(acc) ? acc[k] : undefined), o);

function humanize(s: string): string {
  return s
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/^./, (c) => c.toUpperCase());
}

function fmtDate(v: unknown): string | null {
  if (typeof v !== "string" || !v) return null;
  const d = new Date(v.length === 10 ? `${v}T12:00:00Z` : v);
  if (Number.isNaN(d.getTime())) return v;
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/Los_Angeles" }).format(d);
}
const money = (v: unknown) =>
  typeof v === "number" ? new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(v) : null;
const pct = (v: unknown) => (typeof v === "number" ? `${Math.round(v * 1000) / 1000}%` : null);
const plain = (v: unknown): string | null => {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "string") return /^[A-Z][a-zA-Z]+$/.test(v) && /[a-z][A-Z]/.test(v) ? humanize(v) : v;
  if (typeof v === "number") return String(v);
  return null;
};

function address(a: unknown): string | null {
  if (!isObj(a)) return null;
  if (typeof a.fullStreetAddress === "string" && a.fullStreetAddress) return a.fullStreetAddress;
  const line = [a.line, a.line2].filter(Boolean).join(" ");
  const tail = [a.city, a.stateCode ?? a.state, a.zipCode ?? a.postalCode].filter(Boolean).join(", ");
  return [line, tail].filter(Boolean).join(", ") || null;
}

function rows(pairs: [string, string | null | undefined][]): DetailRow[] {
  return pairs.filter((p): p is [string, string] => Boolean(p[1])).map(([label, value]) => ({ label, value }));
}

// ── flatten everything ──

function flatten(value: unknown, path: string, out: DetailRow[], depth = 0) {
  if (out.length >= 2500 || depth > 6) return;
  if (value === null || value === undefined || value === "") return;
  if (Array.isArray(value)) {
    value.forEach((v, i) => flatten(v, `${path}[${i + 1}]`, out, depth + 1));
    return;
  }
  if (isObj(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE.test(k) || NOISE.test(k)) continue;
      flatten(v, path ? `${path}.${k}` : k, out, depth + 1);
    }
    return;
  }
  const leaf = path.split(".").pop() ?? path;
  if (SENSITIVE.test(leaf)) return;
  const shown =
    typeof value === "string" && /^\d{4}-\d{2}-\d{2}(T|$)/.test(value) ? (fmtDate(value) ?? value) : plain(value) ?? String(value);
  out.push({ label: path, value: shown });
}

// ── mapping ──

type Mapped = Pick<VestaLoanDetail, "headline" | "sections" | "borrowers" | "stages" | "allFields">;

function mapLoan(loan: Json): Mapped {
  const product = get(loan, "loanProduct");
  const prop = get(loan, "subjectProperty");
  const lo = get(loan, "loanOriginator");

  const sections: DetailSection[] = [
    {
      title: "Loan",
      rows: rows([
        ["Loan number", plain(loan.loanNumber)],
        ["Channel", plain(loan.loanChannel)],
        ["Loan type", plain(loan.loanType)],
        ["Purpose", plain(loan.loanPurpose)],
        ["Loan amount", money(loan.loanAmount)],
        ["Purchase price", money(loan.salesContractPurchasePrice)],
        ["Down payment", money(loan.downPaymentAmount)],
        ["LTV / CLTV", [pct(loan.loanToValueRatio), pct(loan.combinedLoanToValueRatio)].filter(Boolean).join(" / ") || null],
        ["DTI", pct(loan.debtToIncomeRatio)],
        ["Lowest median credit score", plain(loan.lowestMedianCreditScore)],
        ["Total monthly income", money(loan.totalMonthlyIncome)],
        ["Lead source", plain(loan.leadSourceId)],
      ]),
    },
    {
      title: "Product, rate and lock",
      rows: rows([
        ["Program", plain(get(product, "programName"))],
        ["Mortgage type", plain(get(product, "mortgageType"))],
        ["Amortization", plain(get(product, "loanAmortizationType"))],
        ["Term", typeof get(product, "loanTermMonthsCount") === "number" ? `${get(product, "loanTermMonthsCount")} months` : null],
        ["Note rate", pct(get(product, "noteRate"))],
        ["APR", pct(get(product, "annualPercentageRate"))],
        ["P&I payment", money(loan.mortgagePrincipalAndInterestMonthlyPayment)],
        ["Lock status", plain(get(product, "rateLockStatus"))],
        ["Lock period", typeof get(product, "rateLockPeriod") === "number" ? `${get(product, "rateLockPeriod")} days` : null],
        ["Locked on", fmtDate(get(product, "rateLockedDate"))],
        ["Lock expires", fmtDate(get(product, "rateLockExpiresDate"))],
      ]),
    },
    {
      title: "Property",
      rows: rows([
        ["Address", address(get(prop, "address"))],
        ["County", plain(get(prop, "address", "county"))],
        ["Intended usage", plain(get(prop, "intendedUsageType"))],
        ["Units", plain(get(prop, "numberOfUnits"))],
        ["Estimated value", money(get(prop, "estimatedValueAmount"))],
        ["Appraised value", money(get(prop, "actualValueAmount"))],
      ]),
    },
    {
      title: "Dates and TRID",
      rows: rows([
        ["Application date", fmtDate(loan.loanApplicationDate)],
        ["TRID triggered", fmtDate(loan.tridTriggeredDate)],
        ["LE must be sent by", fmtDate(loan.loanEstimateNeedsToBeSentDate)],
        ["CD must be sent by", fmtDate(loan.closingDisclosureNeedsToBeSentDate)],
        ["Estimated closing", fmtDate(loan.closingDateEstimate)],
        ["Closing date", fmtDate(loan.closingDate)],
        ["Disbursement", fmtDate(loan.disbursementDate)],
        ["Funded", fmtDate(loan.fundedDate)],
        ["First payment", fmtDate(loan.scheduledFirstPaymentDate)],
        ["Created in Vesta", fmtDate(loan.createdAt)],
      ]),
    },
    {
      title: "Team",
      rows: rows([
        ["Loan originator", plain(get(lo, "fullName"))],
        ["LO NMLS", plain(get(lo, "nmlsId"))],
        ["LO email", plain(get(lo, "email"))],
        ["LO phone", plain(get(lo, "phoneNumber"))],
        ["Branch", plain(get(lo, "organizationBranchName"))],
        ...(Array.isArray(loan.assignedUsers)
          ? (loan.assignedUsers as unknown[]).map(
              (u, i): [string, string | null] => [`Assigned user ${i + 1}`, [plain(get(u, "fullName")), plain(get(u, "email"))].filter(Boolean).join(" · ") || null],
            )
          : []),
        ["Underwriter note", plain(loan.underwriterNote)],
      ]),
    },
  ].filter((s) => s.rows.length > 0);

  const borrowers: BorrowerCard[] = (Array.isArray(loan.borrowers) ? (loan.borrowers as Json[]) : []).map((b) => {
    const name =
      plain(b.fullName) ?? ([b.firstName, b.middleName, b.lastName].filter(Boolean).join(" ") || "Borrower");
    const phones = Array.isArray(b.phoneNumbers)
      ? (b.phoneNumbers as Json[]).map((p) => [plain(p.number), plain(p.type)].filter(Boolean).join(" ")).filter(Boolean).join(", ")
      : null;
    const scores = Array.isArray(b.creditScores)
      ? (b.creditScores as Json[]).map((s) => [plain(s.bureau), plain(s.score)].filter(Boolean).join(" ")).filter(Boolean).join(", ")
      : null;
    return {
      name,
      rows: rows([
        ["Email", plain(b.emailAddress)],
        ["Phone", phones || null],
        ["Current address", address(b.currentAddress)],
        ["eConsent (E-SIGN)", b.econsentStatus ? `${plain(b.econsentStatus)}${b.econsentCapturedOn ? ` · ${fmtDate(b.econsentCapturedOn)}` : ""}` : "Not captured"],
        ["Median credit score", plain(get(b, "medianCreditScore", "score"))],
        ["Credit scores", scores || null],
        ["Marital status", plain(b.maritalStatus)],
        ["Citizenship", plain(b.citizenshipType)],
        ["First-time homebuyer", plain(b.firstTimeHomebuyerIndicator)],
      ]),
    };
  });

  const stages = (Array.isArray(loan.loanStages) ? (loan.loanStages as Json[]) : [])
    .map((s) => ({ name: plain(s.templateName) ?? "Stage", started: fmtDate(s.startDate ?? s.initialStartDate) ?? "" }));

  const allFields: DetailRow[] = [];
  flatten(loan, "", allFields);
  allFields.sort((a, b) => a.label.localeCompare(b.label));

  const lockStatus = plain(get(product, "rateLockStatus"));
  const headline: Headline = {
    name: borrowers[0]?.name,
    state: plain(get(prop, "address", "stateCode")) ?? plain(get(prop, "address", "state")) ?? undefined,
    purpose: plain(loan.loanPurpose) ?? undefined,
    amount: money(loan.loanAmount)?.replace(/\.00$/, "") ?? undefined,
    program: plain(get(product, "programName")) ?? undefined,
    lock: lockStatus
      ? [pct(get(product, "noteRate")), lockStatus, fmtDate(get(product, "rateLockExpiresDate")) ? `exp ${fmtDate(get(product, "rateLockExpiresDate"))}` : null].filter(Boolean).join(" · ")
      : undefined,
    closing: fmtDate(loan.closingDate) ?? fmtDate(loan.closingDateEstimate) ?? undefined,
  };

  return { headline, sections, borrowers, stages, allFields };
}

function mapCondition(c: Json): VestaCondition | null {
  const status = String(c.conditionStatus ?? c.status ?? "");
  if (/cancel/i.test(status)) return null;
  const done = /^(Approved|ManuallyCompleted|AutomaticallyCompleted)$/i.test(status);
  const ready = /^ReadyToApprove$/i.test(status);
  return {
    text: plain(c.objectiveName) ?? plain(c.taskTemplateName) ?? plain(c.documentTypeName) ?? "Condition",
    owner: plain(c.entityDisplayName) ?? "",
    status: done ? "Cleared" : ready ? "Received" : "Open",
    category: plain(c.conditionCategory) ?? "",
    timing: plain(c.conditionTiming) ?? "",
    message: plain(c.externalFacingMessage),
  };
}

const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => plain(x)).filter((x): x is string => Boolean(x)) : []);

function mapNote(n: Json): VestaNote {
  return { id: String(n.id ?? ""), text: plain(n.message) ?? "", by: plain(n.createdBy), at: plain(n.createdAt), conditionId: plain(n.conditionId), taskId: plain(n.objectiveTaskId) };
}

function conditionCard(c: Json, docs: Map<string, Json>, notes: VestaNote[]): ConditionCard {
  const status = String(c.status ?? "");
  const id = String(c.id ?? c.conditionId ?? "");
  const required = (Array.isArray(c.documentConditions) ? (c.documentConditions as Json[]) : []).flatMap((dc) => (Array.isArray(dc.requiredDocumentTypes) ? (dc.requiredDocumentTypes as Json[]).map((t) => plain(t.name)).filter((x): x is string => Boolean(x)) : []));
  const attached = strs(c.associatedDocumentIds).map((d) => docs.get(d.toLowerCase())).filter((d): d is Json => Boolean(d)).map(mapDocument);
  const inline = (Array.isArray(c.notes) ? (c.notes as Json[]) : []).map(mapNote);
  const seen = new Set(inline.map((n) => n.id));
  return {
    id,
    taskId: plain(c.taskId),
    name: plain(c.taskTemplateName) ?? plain(c.documentTypeName) ?? plain(c.objectiveName) ?? "Condition",
    objective: plain(c.objectiveName),
    vestaStatus: status,
    conditionStatus: plain(c.conditionStatus),
    category: plain(c.conditionCategory) ?? "",
    timing: plain(c.conditionTiming) ?? "",
    severity: plain(c.conditionSeverity),
    source: plain(c.conditionSource),
    type: plain(c.taskTemplateType),
    forWhom: plain(c.entityDisplayName),
    instructions: plain(c.instructionsOverride) ?? plain(c.internalInstructions) ?? plain(c.instructions) ?? plain(c.instruction) ?? plain(c.additionalInstructions),
    borrowerMessage: plain(c.externalFacingMessage),
    requiredDocs: [...new Set(required)],
    attachedDocs: attached,
    atFault: strs(c.conditionAtFaultUsers),
    readySince: plain(c.lastReadyAt) ?? plain(c.firstReadyAt),
    completedAt: plain(c.completedAt),
    completedBy: plain(c.completedBy),
    cancelled: /cancel/i.test(status) || /cancel/i.test(String(c.conditionStatus ?? "")),
    cancelReason: plain(c.cancellationReasonDescription) ?? plain(c.cancellationReason),
    notes: [...inline, ...notes.filter((n) => (n.conditionId === id || (n.taskId && n.taskId === plain(c.taskId))) && !seen.has(n.id))],
    link: plain(c.externalLinkUrl) ? { name: plain(c.externalLinkName) ?? "Link", url: plain(c.externalLinkUrl)! } : null,
  };
}

function mapDocument(d: Json): VestaDocument {
  return {
    name: plain(d.nameOverride) ?? plain(d.documentTypeName) ?? "Document",
    status: plain(d.status) ?? "",
    uploaded: fmtDate(d.uploadedTimestamp) ?? "",
    expired: d.isExpired === true,
  };
}

export async function getJson(path: string, env?: VestaEnv): Promise<unknown> {
  const res = await vestaFetch(path, { signal: AbortSignal.timeout(20_000) }, env);
  if (!res.ok) {
    const body = (await res.text()).slice(0, 200).replace(/\s+/g, " ");
    throw new Error(`${res.status}${body ? `: ${body}` : ""}`);
  }
  return res.json();
}

export async function loadVestaLoanDetail(vestaLoanId: string): Promise<VestaLoanDetail> {
  const id = encodeURIComponent(vestaLoanId);
  const [loanR, condR, docR, noteR] = await Promise.allSettled([
    getJson(`/loans/${id}`),
    getJson(`/loans/${id}/objective-conditions`),
    getJson(`/loans/${id}/documents`),
    getJson(`/loans/${id}/notes`),
  ]);
  const errors: string[] = [];
  const why = (r: PromiseRejectedResult) => (r.reason instanceof Error ? r.reason.message : String(r.reason));

  let base: Mapped = { headline: {}, sections: [], borrowers: [], stages: [], allFields: [] };
  if (loanR.status === "fulfilled" && isObj(loanR.value)) base = mapLoan(loanR.value);
  else if (loanR.status === "rejected") errors.push(`Loan: ${why(loanR)}`);

  let conditions: VestaCondition[] = [];
  if (condR.status === "fulfilled" && Array.isArray(condR.value)) {
    conditions = (condR.value as Json[]).map(mapCondition).filter((c): c is VestaCondition => c !== null);
  } else if (condR.status === "rejected") errors.push(`Conditions: ${why(condR)}`);

  let documents: VestaDocument[] = [];
  if (docR.status === "fulfilled" && Array.isArray(docR.value)) {
    documents = (docR.value as Json[]).filter((d) => d.status !== "Archived").map(mapDocument);
  } else if (docR.status === "rejected") errors.push(`Documents: ${why(docR)}`);

  const notes = noteR.status === "fulfilled" && Array.isArray(noteR.value) ? (noteR.value as Json[]).map(mapNote).sort((a, b) => (b.at ?? "").localeCompare(a.at ?? "")) : [];
  if (noteR.status === "rejected") errors.push(`Notes: ${why(noteR)}`);
  const docsById = new Map(docR.status === "fulfilled" && Array.isArray(docR.value) ? (docR.value as Json[]).map((d) => [String(d.id ?? "").toLowerCase(), d] as const) : []);
  const conditionCards = condR.status === "fulfilled" && Array.isArray(condR.value) ? (condR.value as Json[]).map((c) => conditionCard(c, docsById, notes)) : [];

  const raw = loanR.status === "fulfilled" && isObj(loanR.value) ? loanR.value : null;
  const rawConditions = condR.status === "fulfilled" && Array.isArray(condR.value) ? (condR.value as unknown[]) : null;
  return { ...base, conditions, conditionCards, notes, documents, errors, raw, rawConditions };
}
