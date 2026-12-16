/**
 * What a person (or a bot) can do on a task straight from the loan page. Browser-safe.
 *
 * Autonomy rule (Mark, 2026-12-16, option A "Internal work only"): "Always" can be switched on
 * only for work that stays inside Vesta and the admin. Anything that reaches the borrower
 * (emails, texts, disclosures) or their credit (credit pulls), and rate locks and underwriting
 * decisions, always needs a person's "Do it" click. AUS is never Always either: some products
 * don't need an AUS run, so a person decides per loan (Mark, 2026-12-16). Delivery checks only read
 * Vesta and write a note on the loan, so they may be Always too.
 */

export type TaskKind = "application" | "econsent" | "credit" | "aus" | "pricing" | "compliance" | "contact" | "disclosure" | "income" | "assets" | "mi" | "delivery";

/** internal: stays in Vesta and the admin. borrower / credit / rate: needs a person's click every time. */
export type Reach = "internal" | "borrower" | "credit" | "rate";

export type TaskAction = {
  kind: TaskKind;
  /** The "Do it" button's words, or null when the task opens a panel instead (a person fills something in or confirms). */
  doIt: string | null;
  reach: Reach;
  /** The Vesta action closes the task by itself when it succeeds, so there is no separate Done. */
  selfCompletes?: boolean;
  /** Depends on the product (some products don't need it), so a person decides each time: never Always. */
  perLoan?: boolean;
  /** A person can close it as "not needed for this product", with a note on the Vesta loan. */
  canSkip?: string;
  /** The Vesta API call the task's button makes, shown on the task. */
  calls: string;
  /** kind "contact": the loan's contact type, and which types in Vesta's company list fit it. */
  contact?: { type: string; label: string; from: string[] };
  /** kind "disclosure": the UFF package names a person can pick, first is the default. */
  packages?: string[];
  /** kind "income" / "assets" / "mi": the vendors UFF uses, first is the default (Mark, 2026-12-16). */
  vendors?: string[];
  /** kind "delivery": the Vesta delivery types (Loan.loanDeliveries[].deliveryType) that prove it, and what to call it. */
  delivery?: { types: string[]; label: string };
};

/**
 * Delivery tasks: the document goes out in a Vesta disclosure package (or is recorded as an
 * outside delivery). "Check Vesta" reads the loan's deliveries, writes a note and closes the task.
 * Reading Vesta and writing a note is internal work, so Always is allowed.
 */
const delivery = (label: string, ...types: string[]): TaskAction => ({
  kind: "delivery",
  doIt: "Check Vesta",
  reach: "internal",
  calls: "GET /loans/{loanId} (loanDeliveries), POST /loans/{loanId}/notes; outside delivery: POST /loans/{loanId}/disclosures/external-deliveries",
  delivery: { types, label },
});

const TITLE = ["TitleAgent", "ClosingAgent", "EscrowAgent"];
const INSURANCE = ["InsuranceAgent", "PropertyAndCasualtyInsuranceCompany"];
const contact = (type: string, label: string, from: string[]): TaskAction => ({
  kind: "contact",
  doIt: null,
  reach: "internal",
  calls: "POST /loans/{loanId}/file-contacts/from-global",
  contact: { type, label, from },
});

export const TASK_ACTIONS: Record<string, TaskAction> = {
  "SU-01": { kind: "application", doIt: null, reach: "internal", calls: "PATCH /loans/{loanId}, /borrowers/{id}, /subject-property" },
  "SU-07": { kind: "application", doIt: null, reach: "internal", calls: "PATCH /loans/{loanId}, /borrowers/{id}, /subject-property" },
  "SU-04": { kind: "econsent", doIt: null, reach: "borrower", selfCompletes: true, calls: "POST /loans/{loanId}/borrowers/{id}/econsent" },
  "SU-06": { kind: "credit", doIt: null, reach: "credit", selfCompletes: true, calls: "POST /loans/{loanId}/credit (Factual Data)" },
  "SU-08": { kind: "aus", doIt: "Run DU", reach: "internal", selfCompletes: true, perLoan: true, canSkip: "Not needed for this product", calls: "POST /loans/{loanId}/aus" },
  "SU-09": { kind: "pricing", doIt: "Run pricing", reach: "rate", calls: "POST /loans/{loanId}/pricing/quote-scenarios (Optimal Blue)" },
  "DS-02": { kind: "compliance", doIt: "Run compliance test", reach: "internal", calls: "PUT /loans/{loanId}/compliance/run" },
  "CT-03": { kind: "compliance", doIt: "Run compliance test", reach: "internal", calls: "PUT /loans/{loanId}/compliance/run" },
  "DS-03": { kind: "disclosure", doIt: null, reach: "borrower", packages: ["Predisclosure", "LoanEstimate"], calls: "POST /loans/{loanId}/disclosures/preview, then /disclosures/send (DocMagic)" },
  "PR-09": { kind: "income", doIt: null, reach: "borrower", vendors: ["Truv", "AccountChek"], calls: "POST /loans/{loanId}/income-verification/order" },
  "PR-12": { kind: "assets", doIt: null, reach: "borrower", vendors: ["AccountChek", "Truv"], calls: "POST /loans/{loanId}/asset-verification/order" },
  "UW-11": { kind: "mi", doIt: null, reach: "internal", vendors: ["Enact"], calls: "POST /loans/{loanId}/mi/view-quotes, then /mi/order" },
  "DS-04": delivery("Written List of Service Providers", "SSPL", "LoanEstimate"),
  "DS-05": delivery("Your Home Loan Toolkit", "HomeLoanToolkit"),
  "DS-06": delivery("homeownership counseling list", "HomeCounselingDisclosure"),
  "DS-07": delivery("ECOA notice of right to a copy of valuations", "AppraisalDisclosure"),
  "DS-09": delivery("Affiliated Business disclosure", "AffiliatedBusinessDisclosure"),
  "DS-10": delivery("4506-C", "Form4506C"),
  "PR-23": delivery("Notice of Special Flood Hazards", "FloodNotice"),
  "UW-07": delivery("appraisal copy", "Appraisal"),
  "CT-08": delivery("Closing Disclosure", "ClosingDisclosure"),
  "TX-03": delivery("Texas 12-day notice", "Texas12DayNotice"),
  "PR-02": contact("TitleAgent", "title company", TITLE),
  "PR-03": contact("EscrowAgent", "escrow company", ["EscrowAgent", "ClosingAgent", "TitleAgent"]),
  "AL-02": contact("ClosingAgent", "closing agent", TITLE),
  "KY-03": contact("ClosingAgent", "closing agent", TITLE),
  "VA-03": contact("ClosingAgent", "settlement agent", TITLE),
  "PR-20": contact("HomeInsuranceAgent", "homeowners insurance agent", INSURANCE),
  "CT-13": contact("HomeInsuranceAgent", "homeowners insurance agent", INSURANCE),
  "PR-22": contact("FloodInsuranceAgent", "flood insurance agent", INSURANCE),
};

/** Tasks a bot may do on its own every time. Only internal work, and only where the bot can do the whole thing. */
export const canAlways = (templateId: string): boolean => {
  const a = TASK_ACTIONS[templateId];
  return Boolean(a && a.reach === "internal" && a.doIt && !a.perLoan);
};

export const ALWAYS_TASKS = Object.keys(TASK_ACTIONS).filter(canAlways);

export const ALWAYS_RULE =
  "Always is only for work inside Vesta and the admin. Emails, texts, disclosures, credit pulls, rate locks and underwriting decisions need you to click Do it each time.";

/** Saved in task_settings under "auto_tasks": { beta: ["SU-08"], prod: [] }. */
export type AutoTasks = Partial<Record<"beta" | "prod", string[]>>;

export const autoOn = (auto: AutoTasks, env: string, templateId: string): boolean =>
  canAlways(templateId) && Boolean(auto[env === "prod" ? "prod" : "beta"]?.includes(templateId));

/** evidence_ref while a bot's AUS job runs, so the next sweep can check it. */
export const AUS_JOB_PREFIX = "job:aus:";
