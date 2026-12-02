/**
 * Today's drafts, saved by the background drafter (migration 20261202020000_draft_queue.sql).
 * Draft ids already carry the day (daily-<loan>-<yyyy-mm-dd>), so a saved draft is the same
 * draft a page would have built.
 */

import { getSupabaseAdmin } from "./supabase/admin";
import type { Draft } from "./drafts";
import type { VestaEnv } from "./vesta/config";

const configured = () => Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
/** The day in draft ids (UTC, as lib/drafts.ts writes them). */
export const draftDay = () => new Date().toISOString().slice(0, 10);

export type StoredDrafts = { available: boolean; drafts: Draft[]; loans: Map<string, string>; why: string | null };

/** Today's saved drafts for these loans, and when each loan was drafted. */
export async function loadStoredDrafts(env: VestaEnv, loanRefs?: string[]): Promise<StoredDrafts> {
  const out: StoredDrafts = { available: false, drafts: [], loans: new Map(), why: null };
  if (!configured()) return { ...out, why: "Supabase isn't set up." };
  const r = await getSupabaseAdmin().from("draft_queue").select("loan_ref, task_type, draft, built_at").eq("vesta_env", env).eq("day", draftDay()).limit(5000);
  if (r.error) return { ...out, why: r.error.message };
  const want = loanRefs ? new Set(loanRefs) : null;
  for (const row of r.data ?? []) {
    if (want && !want.has(row.loan_ref)) continue;
    out.loans.set(row.loan_ref, row.built_at);
    if (row.task_type !== "none" && row.draft) out.drafts.push(row.draft as Draft);
  }
  return { ...out, available: true };
}

/** Replaces today's drafts for these loans. */
export async function saveDrafts(env: VestaEnv, loanRefs: string[], drafts: Draft[]): Promise<string | null> {
  if (!configured()) return "Supabase isn't set up.";
  const db = getSupabaseAdmin();
  const day = draftDay();
  const now = new Date().toISOString();
  const has = new Set(drafts.map((d) => d.loanId));
  const rows = [
    ...drafts.map((d) => ({ id: d.id, vesta_env: env, loan_ref: d.loanId, day, task_type: d.taskType, draft: d, built_at: now })),
    ...loanRefs.filter((l) => !has.has(l)).map((l) => ({ id: `none-${l}-${day}`, vesta_env: env, loan_ref: l, day, task_type: "none", draft: null, built_at: now })),
  ];
  // A loan rebuilt later in the day drops drafts it no longer has.
  const del = await db.from("draft_queue").delete().eq("vesta_env", env).eq("day", day).in("loan_ref", loanRefs);
  if (del.error) return del.error.message;
  for (let i = 0; i < rows.length; i += 200) {
    const r = await db.from("draft_queue").upsert(rows.slice(i, i + 200), { onConflict: "id" });
    if (r.error) return r.error.message;
  }
  return null;
}
