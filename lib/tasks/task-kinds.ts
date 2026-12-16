/**
 * What a person (or a bot) can do on a task straight from the loan page. Browser-safe.
 *
 * Autonomy rule (Mark, 2026-12-16, option A "Internal work only"): "Always" can be switched on
 * only for work that stays inside Vesta and the admin. Anything that reaches the borrower
 * (emails, texts, disclosures) or their credit (credit pulls), and rate locks and underwriting
 * decisions, always needs a person's "Do it" click. AUS is never Always either: some products
 * don't need an AUS run, so a person decides per loan (Mark, 2026-12-16).
 */

export type TaskKind = "application" | "econsent" | "credit" | "aus" | "pricing" | "compliance";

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
};

export const TASK_ACTIONS: Record<string, TaskAction> = {
  "SU-01": { kind: "application", doIt: null, reach: "internal" },
  "SU-07": { kind: "application", doIt: null, reach: "internal" },
  "SU-04": { kind: "econsent", doIt: null, reach: "borrower", selfCompletes: true },
  "SU-06": { kind: "credit", doIt: null, reach: "credit", selfCompletes: true },
  "SU-08": { kind: "aus", doIt: "Run DU", reach: "internal", selfCompletes: true, perLoan: true, canSkip: "Not needed for this product" },
  "SU-09": { kind: "pricing", doIt: "Run pricing", reach: "rate" },
  "DS-02": { kind: "compliance", doIt: "Run compliance test", reach: "internal" },
  "CT-03": { kind: "compliance", doIt: "Run compliance test", reach: "internal" },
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
