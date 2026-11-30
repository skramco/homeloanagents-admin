/**
 * Where each task gets done in Vesta: the screen a person uses, and the API call a bot uses.
 * Endpoints are from Vesta's OpenAPI spec (pro-api SK.Pro.Integrations.LOS/Vesta/vesta-openapi.json).
 * The admin tracks the work; the work itself happens in Vesta.
 */

export type VestaAction = { ui: string; api: string };

const BY_BOT: Record<string, VestaAction> = {
  intake_setup: { ui: "Loan summary and borrower details", api: "PATCH /loans/{loanId}, PATCH /loans/{loanId}/borrowers/{borrowerId}" },
  disclosure: { ui: "Disclosures", api: "POST /loans/{loanId}/disclosures/preview, then /disclosures/send" },
  lock_and_pricing: { ui: "Pricing", api: "POST /loans/{loanId}/pricing/request-rate-lock (Mark approves)" },
  credit: { ui: "Credit and AUS", api: "POST /loans/{loanId}/credit, POST /loans/{loanId}/aus" },
  income: { ui: "Income and employment", api: "PATCH /loans/{loanId}/incomes/{incomeId}" },
  asset: { ui: "Assets", api: "PATCH /loans/{loanId}/assets/{assetId}" },
  title_and_escrow: { ui: "Subject property: title and escrow; file contacts", api: "PATCH /loans/{loanId}/subject-property, POST /loans/{loanId}/file-contacts" },
  property_and_insurance: { ui: "Subject property: flood and insurance", api: "PATCH /loans/{loanId}/subject-property" },
  appraisal: { ui: "Appraisal", api: "POST /loans/{loanId}/appraisals/order" },
  conditions: { ui: "Conditions", api: "POST /loans/{loanId}/objective-conditions/{conditionId}/update-condition" },
  borrower_concierge: { ui: "Borrower tasks", api: "PUT /loans/{loanId}/objective-tasks/{taskId}/external-message" },
  closing: { ui: "Closing", api: "POST /loans/{loanId}/closing-scheduling, PATCH /loans/{loanId}/closing-costs/{id}" },
  funding: { ui: "Funding", api: "PATCH /loans/{loanId}" },
  post_close: { ui: "Post closing", api: "PATCH /loans/{loanId}" },
  compliance_qc: { ui: "Compliance", api: "PUT /loans/{loanId}/compliance/run" },
};

const BY_TASK: Record<string, Partial<VestaAction>> = {
  "SU-06": { ui: "Credit", api: "POST /loans/{loanId}/credit" },
  "SU-08": { ui: "AUS", api: "POST /loans/{loanId}/aus" },
  "SU-04": { ui: "Borrower eConsent", api: "POST /loans/{loanId}/borrowers/{borrowerId}/econsent" },
  "DS-15": { api: "POST /loans/{loanId}/disclosures/preview-change-in-circumstances" },
  "DS-17": { api: "POST /loans/{loanId}/disclosures/send-denial-notice or /send-notice-of-incompleteness" },
  "PR-05": { ui: "Appraisal", api: "POST /loans/{loanId}/appraisals/order" },
  "UW-04": { ui: "Underwriting decision", api: "POST /loans/{loanId}/underwriter-decision/make-decision (underwriter)" },
  "UW-11": { ui: "Mortgage insurance", api: "POST /loans/{loanId}/mi/order" },
  "CN-08": { ui: "Pricing", api: "POST /loans/{loanId}/pricing/request-extension (Mark approves)" },
  "CT-14": { ui: "Closing scheduling", api: "POST /loans/{loanId}/closing-scheduling" },
  "PR-40": { ui: "Loan stage", api: "POST /loans/{loanId}/aus, then PUT /loans/{loanId}/loan-stage" },
};

export function vestaActionFor(taskId: string, bot: string): VestaAction {
  const base = BY_BOT[bot] ?? { ui: "Loan file", api: "PATCH /loans/{loanId}" };
  return { ...base, ...BY_TASK[taskId] };
}

/** Link to the loan in Vesta's web app, when VESTA_<ENV>_APP_URL is set (for example https://uff.beta.vesta.com). */
export function vestaLoanUrl(env: string, vestaLoanId: string | null): string | null {
  const base = env === "prod" ? process.env.VESTA_PROD_APP_URL : process.env.VESTA_BETA_APP_URL;
  if (!base || !vestaLoanId) return null;
  return `${base.replace(/\/+$/, "")}/loans/${encodeURIComponent(vestaLoanId)}`;
}

/** Tasks a bot can write a Vesta plan for (lib/tasks/plans.ts PROPOSERS). Safe to import in the browser. */
export const PLANNABLE_TASKS = ["DS-02", "CT-03"];
