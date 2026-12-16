/**
 * The one place the admin reads the HLA pipeline view on a schedule.
 *
 * syncPipeline (every 30 minutes, and from the Pipeline page's Refresh button) reads the view
 * (one Vesta call per 50 loans), saves every loan to hla_loans.snapshot, records the run in
 * task_settings ("pipeline_sync_<env>"), then refetches details only for loans that changed
 * (lib/vesta/loan-cache.ts). Pages and the other jobs read that saved copy with
 * loadSyncedPipeline, and fall back to calling Vesta only when there is no fresh copy for the
 * view in use (no sync yet, the view was just changed, or the sync has been failing).
 */

import { getSupabaseAdmin } from "../supabase/admin";
import { saveHlaLoans } from "../hla-loans";
import { activeLoan } from "../tasks/stages";
import type { Loan } from "../types";
import type { VestaEnv } from "./config";
import { loadVestaPipelineFor, type VestaPipelineResult } from "./pipeline";
import { refreshDetails, type RefreshResult } from "./loan-cache";
import { resolvedVestaConfig } from "./view-settings";

export type SyncMeta = {
  /** When the last good sync started; its loans have last_seen_at at or after this. */
  at: string;
  viewId: string | null;
  total: number | null;
  columns: string[];
  /** Vesta loan ids in view order. */
  ids: string[];
  lastError?: string | null;
  lastErrorAt?: string | null;
};

const configured = () => Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
const metaKey = (env: VestaEnv) => `pipeline_sync_${env}`;
const chunks = <T,>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

/** A copy older than this is not used; pages call Vesta instead. The sync runs every 30 minutes. */
export const SYNC_FRESH_MS = 75 * 60_000;

export async function loadMeta(env: VestaEnv): Promise<SyncMeta | null> {
  if (!configured()) return null;
  const r = await getSupabaseAdmin().from("task_settings").select("value").eq("key", metaKey(env)).maybeSingle();
  const v = r.data?.value as SyncMeta | undefined;
  return v && typeof v.at === "string" && Array.isArray(v.ids) ? v : null;
}

export async function saveMeta(env: VestaEnv, meta: SyncMeta): Promise<void> {
  if (!configured()) return;
  await getSupabaseAdmin()
    .from("task_settings")
    .upsert({ key: metaKey(env), value: meta, updated_by: "pipeline-sync", updated_at: new Date().toISOString() })
    .then(() => undefined, () => undefined);
}

export type SyncResult = {
  ok: boolean;
  env: VestaEnv;
  loans: number;
  pipelineCalls: number;
  details: RefreshResult | null;
  error: string | null;
};

/** Reads the pipeline view once, saves it, and refreshes details for loans that changed. */
export async function syncPipeline(env: VestaEnv, opts: { detailBudgetMs?: number } = {}): Promise<SyncResult> {
  const viewId = (await resolvedVestaConfig(env)).pipelineViewId;
  const at = new Date().toISOString();
  const pipe = await loadVestaPipelineFor(env);
  const pipelineCalls = Math.max(1, Math.ceil((pipe.total ?? pipe.loans.length) / 50));
  if (pipe.error) {
    const prev = await loadMeta(env);
    if (prev) await saveMeta(env, { ...prev, lastError: pipe.error, lastErrorAt: at });
    return { ok: false, env, loans: 0, pipelineCalls, details: null, error: pipe.error };
  }
  const saved = await saveHlaLoans(env, pipe.loans);
  if (!saved.ok) return { ok: false, env, loans: pipe.loans.length, pipelineCalls, details: null, error: saved.error };
  await saveMeta(env, {
    at,
    viewId,
    total: pipe.total,
    columns: pipe.columns,
    ids: pipe.loans.map((l) => l.id.replace(/^v-/, "").toLowerCase()),
    lastError: null,
    lastErrorAt: null,
  });
  const details = await refreshDetails(env, pipe.loans.filter(activeLoan), opts.detailBudgetMs ?? 15_000).catch((e) => ({
    available: false, why: e instanceof Error ? e.message : String(e), stale: 0, fetched: 0, calls: 0, errors: [],
  }));
  return { ok: true, env, loans: pipe.loans.length, pipelineCalls, details, error: null };
}

/**
 * The pipeline as the last sync saved it, or null when there's no fresh copy of the view in use
 * (the caller then calls Vesta). No Vesta calls.
 */
export async function loadSyncedPipeline(env: VestaEnv, maxAgeMs = SYNC_FRESH_MS): Promise<VestaPipelineResult | null> {
  try {
    const meta = await loadMeta(env);
    if (!meta || Date.now() - new Date(meta.at).getTime() > maxAgeMs) return null;
    if (meta.viewId !== (await resolvedVestaConfig(env)).pipelineViewId) return null;
    const byId = new Map<string, Loan>();
    for (const ids of chunks(meta.ids, 100)) {
      const r = await getSupabaseAdmin().from("hla_loans").select("vesta_loan_id, snapshot").eq("vesta_env", env).in("vesta_loan_id", ids);
      if (r.error) return null;
      for (const row of r.data ?? []) if (row.snapshot) byId.set(row.vesta_loan_id, row.snapshot as Loan);
    }
    const loans = meta.ids.map((id) => byId.get(id)).filter((l): l is Loan => Boolean(l));
    // Missing snapshots (e.g. a partly failed save): don't show a short list, call Vesta instead.
    if (loans.length !== meta.ids.length) return null;
    return { env, loans, total: meta.total, error: null, columns: meta.columns, syncedAt: meta.at };
  } catch {
    return null;
  }
}

/** Saved copy when fresh, else one live read of the view. */
export async function pipelineFor(env: VestaEnv): Promise<VestaPipelineResult> {
  return (await loadSyncedPipeline(env)) ?? (await loadVestaPipelineFor(env));
}
