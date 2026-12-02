/**
 * How long each HLA loan has sat, and who owns it (migration 20261202010000_loan_tracking.sql).
 *
 * The 15-minute pipeline sync (and page loads) record each loan's Vesta stage. When the stage
 * changes, the loan's stage_entered_at moves to now and loan_stage_history gets a row, so the
 * admin can show days in stage and reports can show days per stage. A loan we first see already
 * in a stage takes its entry date from Vesta when Vesta has one for that stage; otherwise it is
 * marked estimated (it has been there at least since we first saw it).
 *
 * Everything degrades to "not tracked yet" when the migration hasn't been run.
 */

import { cache } from "react";
import { getSupabaseAdmin } from "./supabase/admin";
import type { Loan } from "./types";
import type { VestaEnv } from "./vesta/config";
import { matchStage } from "./tasks/stages";

export type Tracking = {
  stage: string | null;
  enteredAt: string | null;
  estimated: boolean;
  owner: string | null;
  ownerSetBy: string | null;
};

export type TrackingResult = { available: boolean; why: string | null; byVestaId: Map<string, Tracking> };

const configured = () => Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
const missingColumn = (e: { code?: string; message?: string } | null) =>
  Boolean(e && (e.code === "42703" || e.code === "42P01" || e.code === "PGRST204" || e.code === "PGRST205" || /column|does not exist|schema cache/i.test(e.message ?? "")));

export const MIGRATION_NOTE = "Run the Supabase migration 20261202010000_loan_tracking.sql to track days in stage and loan owners.";

/** The Vesta loan id of a pipeline loan, lower case, or null for leads. */
export const vestaIdOf = (l: Pick<Loan, "id" | "source">) => (l.source === "vesta" && l.id.startsWith("v-") ? l.id.slice(2).toLowerCase() : null);

/** A Vesta date that marks when the loan entered this stage, when the pipeline view has one. */
function vestaEntryDate(l: Loan, stageIndex: number): string | null {
  const f = l.taskFacts;
  if (!f) return null;
  const d = stageIndex === 0 ? f.applicationDate : stageIndex === 3 ? f.submittedToUw : stageIndex === 7 ? f.funded : null;
  return d ? `${d}T12:00:00Z` : null;
}

const chunks = <T,>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

/**
 * Saves each loan's stage (and a snapshot of the pipeline row) and records stage changes.
 * Returns "missing" when the migration hasn't been run, so the caller can fall back.
 */
export async function saveTracking(env: VestaEnv, loans: Loan[]): Promise<{ ok: true; changed: number } | { ok: false; missing: boolean; error: string }> {
  if (!configured()) return { ok: false, missing: false, error: "Supabase isn't configured." };
  const db = getSupabaseAdmin();
  const mine = loans.map((l) => ({ l, id: vestaIdOf(l) })).filter((x): x is { l: Loan; id: string } => Boolean(x.id));
  if (!mine.length) return { ok: true, changed: 0 };

  const prev = new Map<string, { vesta_stage: string | null; stage_entered_at: string | null; stage_entered_estimated: boolean }>();
  for (const ids of chunks(mine.map((x) => x.id), 100)) {
    const r = await db.from("hla_loans").select("vesta_loan_id, vesta_stage, stage_entered_at, stage_entered_estimated").eq("vesta_env", env).in("vesta_loan_id", ids);
    if (r.error) return { ok: false, missing: missingColumn(r.error), error: r.error.message };
    for (const row of r.data ?? []) prev.set(row.vesta_loan_id, row);
  }

  const now = new Date().toISOString();
  const changed: { id: string; stage: string; entered: string; estimated: boolean; hadStage: boolean }[] = [];
  const rows = mine.map(({ l, id }) => {
    const p = prev.get(id);
    const stage = l.vestaStage?.trim() || null;
    let entered = p?.stage_entered_at ?? null;
    let estimated = p?.stage_entered_estimated ?? false;
    if (stage && stage !== p?.vesta_stage) {
      const firstSight = !p?.vesta_stage;
      const fromVesta = firstSight ? vestaEntryDate(l, matchStage(stage).index) : null;
      entered = fromVesta ?? now;
      estimated = firstSight && !fromVesta;
      changed.push({ id, stage, entered, estimated, hadStage: Boolean(p?.vesta_stage) });
    }
    return {
      vesta_loan_id: id,
      vesta_env: env,
      loan_number: /^#(\S+)/.exec(l.vesta)?.[1] ?? null,
      last_seen_at: now,
      vesta_stage: stage ?? p?.vesta_stage ?? null,
      stage_entered_at: entered,
      stage_entered_estimated: estimated,
      snapshot: l,
      snapshot_at: now,
    };
  });

  for (const part of chunks(rows, 100)) {
    const r = await db.from("hla_loans").upsert(part, { onConflict: "vesta_env,vesta_loan_id" });
    if (r.error) return { ok: false, missing: missingColumn(r.error), error: r.error.message };
  }
  if (changed.length) {
    const moved = changed.filter((c) => c.hadStage).map((c) => c.id);
    for (const ids of chunks(moved, 100)) {
      await db.from("loan_stage_history").update({ left_at: now }).eq("vesta_env", env).in("vesta_loan_id", ids).is("left_at", null);
    }
    await db.from("loan_stage_history").insert(changed.map((c) => ({ vesta_env: env, vesta_loan_id: c.id, stage: c.stage, entered_at: c.entered, estimated: c.estimated })));
  }
  return { ok: true, changed: changed.length };
}

/** Stage, entry date and owner for every HLA loan in one environment. */
export const loadTracking = cache(async (env: VestaEnv): Promise<TrackingResult> => {
  const byVestaId = new Map<string, Tracking>();
  if (!configured()) return { available: false, why: "Supabase isn't set up for the admin app.", byVestaId };
  const r = await getSupabaseAdmin()
    .from("hla_loans")
    .select("vesta_loan_id, vesta_stage, stage_entered_at, stage_entered_estimated, owner, owner_set_by")
    .eq("vesta_env", env)
    .limit(2000);
  if (r.error) return { available: false, why: missingColumn(r.error) ? MIGRATION_NOTE : r.error.message, byVestaId };
  for (const row of r.data ?? []) {
    byVestaId.set(row.vesta_loan_id, {
      stage: row.vesta_stage,
      enteredAt: row.stage_entered_at,
      estimated: Boolean(row.stage_entered_estimated),
      owner: row.owner,
      ownerSetBy: row.owner_set_by,
    });
  }
  return { available: true, why: null, byVestaId };
});

/** Assigns a loan to a person (or clears it with null). */
export async function setLoanOwner(env: VestaEnv, vestaId: string, owner: string | null, by: string): Promise<string | null> {
  if (!configured()) return "Supabase isn't set up for the admin app.";
  const r = await getSupabaseAdmin()
    .from("hla_loans")
    .update({ owner, owner_set_by: by, owner_set_at: new Date().toISOString() })
    .eq("vesta_env", env)
    .eq("vesta_loan_id", vestaId.toLowerCase())
    .select("vesta_loan_id");
  if (r.error) return missingColumn(r.error) ? MIGRATION_NOTE : r.error.message;
  if (!r.data?.length) return "This loan isn't on the HLA loan list yet. It is added by the next pipeline sync (every 15 minutes).";
  return null;
}

/** Stage history for one loan, oldest first. */
export async function loadStageHistory(env: VestaEnv, vestaId: string): Promise<{ stage: string; enteredAt: string; estimated: boolean; leftAt: string | null }[]> {
  if (!configured()) return [];
  const r = await getSupabaseAdmin()
    .from("loan_stage_history")
    .select("stage, entered_at, estimated, left_at")
    .eq("vesta_env", env)
    .eq("vesta_loan_id", vestaId.toLowerCase())
    .order("entered_at", { ascending: true })
    .limit(50);
  if (r.error) return [];
  return (r.data ?? []).map((x) => ({ stage: x.stage, enteredAt: x.entered_at, estimated: Boolean(x.estimated), leftAt: x.left_at }));
}

/** Pipeline rows saved by the last sync, when they are fresh enough to use instead of calling Vesta. */
export async function loadSnapshots(env: VestaEnv, maxAgeMs: number): Promise<{ loans: Loan[]; at: string } | null> {
  if (!configured()) return null;
  const since = new Date(Date.now() - maxAgeMs).toISOString();
  const r = await getSupabaseAdmin()
    .from("hla_loans")
    .select("snapshot, snapshot_at")
    .eq("vesta_env", env)
    .gte("snapshot_at", since)
    .not("snapshot", "is", null)
    .limit(2000);
  if (r.error || !r.data?.length) return null;
  const at = r.data.map((x) => x.snapshot_at as string).sort()[0];
  return { loans: r.data.map((x) => x.snapshot as Loan), at };
}
