/**
 * How long a loan should sit in each Vesta stage, and a task in each waiting status, before a
 * person should look. Starting guesses from the Dec 2 2026 review (Mark: "start from your best
 * guess"); tune them on the Task map and settings page once real data is in.
 */

import { getSupabaseAdmin } from "../supabase/admin";
import { tasksDb } from "./store";
import type { TaskStatus } from "./engine";

export type Targets = {
  /** Business days per Vesta stage name. */
  stages: Record<string, number>;
  /** Business days a task may keep one of these statuses. */
  statuses: Partial<Record<TaskStatus, number>>;
  /** Hours a decision may wait before it is past its SLA. */
  decisionHours: number;
};

export const DEFAULT_TARGETS: Targets = {
  stages: {
    Origination: 3,
    Processing: 7,
    Setup: 2,
    Underwriting: 5,
    "Quality Control": 2,
    Docs: 3,
    Funding: 2,
    "Post Closing": 10,
  },
  statuses: {
    waiting_on_borrower: 3,
    waiting_on_third_party: 5,
    needs_human: 1,
    in_progress: 3,
    ready: 1,
  },
  decisionHours: 24,
};

export const TARGET_WHY: Record<string, string> = {
  Origination: "TRID: the LE goes out within 3 business days of a complete application",
  Processing: "Docs, VOE, appraisal and title ordered and mostly back",
  Setup: "Packaging for UFF underwriting",
  Underwriting: "First decision plus one round of conditions",
  "Quality Control": "Review before docs",
  Docs: "The CD must reach the borrower 3 business days before closing",
  Funding: "Funding conditions and wire",
  "Post Closing": "Trailing docs and shipping",
};

export async function loadTargets(): Promise<Targets> {
  const db = await tasksDb();
  if (!db.ok) return DEFAULT_TARGETS;
  const r = await getSupabaseAdmin().from("task_settings").select("value").eq("key", "targets").maybeSingle();
  const v = (r.data?.value ?? {}) as Partial<Targets>;
  return {
    stages: { ...DEFAULT_TARGETS.stages, ...(v.stages ?? {}) },
    statuses: { ...DEFAULT_TARGETS.statuses, ...(v.statuses ?? {}) },
    decisionHours: v.decisionHours ?? DEFAULT_TARGETS.decisionHours,
  };
}

export async function saveTargets(t: Targets, by: string): Promise<string | null> {
  const db = await tasksDb();
  if (!db.ok) return db.why;
  const r = await getSupabaseAdmin().from("task_settings").upsert({ key: "targets", value: t, updated_by: by, updated_at: new Date().toISOString() });
  return r.error?.message ?? null;
}
