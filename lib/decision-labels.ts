/** Decision kinds and their labels. Kept apart from decisions.ts so client components can use them. */

export type DecisionKind = "question" | "batch" | "plan" | "signoff" | "fact" | "person" | "escalation" | "stuck" | "failed_send";

export const KIND_LABEL: Record<DecisionKind, string> = {
  question: "Borrower question",
  batch: "Message batch",
  plan: "Bot plan",
  signoff: "Sign-off",
  fact: "Fact to confirm",
  person: "Needs a person",
  escalation: "Escalation",
  stuck: "Stuck loan",
  failed_send: "Didn't send",
};
