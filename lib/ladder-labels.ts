/** Ladder rung names, safe to import from client components. */

export type Level = "single" | "batch";

export const LEVEL_LABEL: Record<Level, string> = {
  single: "One by one",
  batch: "Batch review",
};

export const LEVEL_NOTE: Record<Level, string> = {
  single: "A person reads and approves each item.",
  batch: "A person checks a random sample; if every one is right, the rest are approved together. Any wrong sample steps it back.",
};

