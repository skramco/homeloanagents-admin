/**
 * Saved copy of each active HLA loan's full Vesta record and objective conditions
 * (migration 20261203010000_vesta_loan_cache.sql).
 *
 * The pipeline sync (lib/vesta/sync.ts) refetches a loan (two Vesta calls) only when:
 *   - there is no copy yet,
 *   - the pipeline view's "Last updated any" date is newer than the copy's,
 *   - a Vesta webhook event for the loan arrived after the copy was taken, or
 *   - the copy is older than MAX_AGE (a safety net; shorter when the view has no update date).
 * Everything else (draft builder, task sweep, Today, Decisions, Inbox) reads the copy.
 * Without the table, callers fall back to calling Vesta as before.
 */

import { getSupabaseAdmin } from "../supabase/admin";
import type { Loan } from "../types";
import type { VestaEnv } from "./config";
import { getJson } from "./loan";

type Json = Record<string, unknown>;
export type CachedDetail = { loan: Json; conditions: unknown[]; fetchedAt: string; vestaUpdatedAt: string | null };
export type CacheRead = { available: boolean; why: string | null; byId: Map<string, CachedDetail> };

const configured = () => Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
const missing = (e: { code?: string; message?: string } | null) =>
  Boolean(e && (e.code === "42P01" || e.code === "PGRST205" || /does not exist|schema cache/i.test(e.message ?? "")));
export const CACHE_MIGRATION_NOTE = "Run the Supabase migration 20261203010000_vesta_loan_cache.sql so loan details are saved instead of fetched from Vesta each time.";

/** With an update date from Vesta, a copy is trusted for a week; without one, for 6 hours. */
const MAX_AGE_WITH_DATE_MS = 7 * 24 * 3600_000;
const MAX_AGE_NO_DATE_MS = 6 * 3600_000;

export const vestaIdOfLoan = (l: Pick<Loan, "id">) => l.id.replace(/^v-/, "").toLowerCase();
const chunks = <T,>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

let tableState: { at: number; ok: boolean; why: string | null } | null = null;

/** Saved details for these Vesta loan ids. */
export async function loadCachedDetails(env: VestaEnv, vestaIds: string[]): Promise<CacheRead> {
  const byId = new Map<string, CachedDetail>();
  if (!configured()) return { available: false, why: "Supabase isn't set up for the admin app.", byId };
  if (tableState && !tableState.ok && Date.now() - tableState.at < 60_000) return { available: false, why: tableState.why, byId };
  const db = getSupabaseAdmin();
  const ids = [...new Set(vestaIds.map((i) => i.toLowerCase()))];
  // Even with no ids, check the table is there so callers know whether to fall back.
  for (const part of ids.length ? chunks(ids, 100) : [[]]) {
    const q = db.from("vesta_loan_cache").select("vesta_loan_id, loan, conditions, fetched_at, vesta_updated_at").eq("vesta_env", env);
    const r = part.length ? await q.in("vesta_loan_id", part) : await q.limit(1);
    if (r.error) {
      const why = missing(r.error) ? CACHE_MIGRATION_NOTE : r.error.message;
      tableState = { at: Date.now(), ok: false, why };
      return { available: false, why, byId };
    }
    if (!part.length) break;
    for (const row of r.data ?? []) {
      byId.set(row.vesta_loan_id, {
        loan: (row.loan ?? {}) as Json,
        conditions: Array.isArray(row.conditions) ? row.conditions : [],
        fetchedAt: row.fetched_at,
        vestaUpdatedAt: row.vesta_updated_at,
      });
    }
  }
  tableState = { at: Date.now(), ok: true, why: null };
  return { available: true, why: null, byId };
}

/** Saves one loan's details (from the sync or the loan page). Errors are ignored: it's a copy. */
export async function saveCachedDetail(env: VestaEnv, vestaId: string, loan: unknown, conditions: unknown, vestaUpdatedAt: string | null): Promise<void> {
  if (!configured()) return;
  await getSupabaseAdmin()
    .from("vesta_loan_cache")
    .upsert(
      {
        vesta_env: env,
        vesta_loan_id: vestaId.toLowerCase(),
        loan: loan && typeof loan === "object" ? loan : null,
        conditions: Array.isArray(conditions) ? conditions : [],
        vesta_updated_at: vestaUpdatedAt,
        fetched_at: new Date().toISOString(),
      },
      { onConflict: "vesta_env,vesta_loan_id" },
    )
    .then(() => undefined, () => undefined);
}

/** Latest webhook event per loan in the last few days (no Vesta call). */
async function recentEvents(env: VestaEnv): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const since = new Date(Date.now() - 3 * 24 * 3600_000).toISOString();
  const r = await getSupabaseAdmin().from("vesta_webhook_events").select("loan_id, received_at").eq("vesta_env", env).gte("received_at", since).limit(5000);
  for (const row of r.data ?? []) {
    const id = String(row.loan_id).toLowerCase();
    if (!out.has(id) || row.received_at > out.get(id)!) out.set(id, row.received_at);
  }
  return out;
}

export type StaleReason = "new" | "changed" | "webhook" | "old";

/** Which loans need fresh details, and why, most urgent first. Pure, for tests. */
export function staleLoans(loans: Loan[], cached: Map<string, CachedDetail>, events: Map<string, string>, now = Date.now()): { loan: Loan; why: StaleReason }[] {
  const out: { loan: Loan; why: StaleReason }[] = [];
  for (const l of loans) {
    const id = vestaIdOfLoan(l);
    const c = cached.get(id);
    const updated = l.vestaUpdatedAt ?? null;
    if (!c) out.push({ loan: l, why: "new" });
    else if (updated && (!c.vestaUpdatedAt || new Date(updated).getTime() > new Date(c.vestaUpdatedAt).getTime())) out.push({ loan: l, why: "changed" });
    else if (events.has(id) && events.get(id)! > c.fetchedAt) out.push({ loan: l, why: "webhook" });
    else if (now - new Date(c.fetchedAt).getTime() > (updated ? MAX_AGE_WITH_DATE_MS : MAX_AGE_NO_DATE_MS)) out.push({ loan: l, why: "old" });
  }
  const rank: Record<StaleReason, number> = { new: 0, changed: 1, webhook: 2, old: 3 };
  return out.sort((a, b) => rank[a.why] - rank[b.why]);
}

export type RefreshResult = { available: boolean; why: string | null; stale: number; fetched: number; calls: number; errors: string[] };

/** Refetches details for loans that changed, two Vesta calls each, within a time budget. */
export async function refreshDetails(env: VestaEnv, loans: Loan[], budgetMs: number): Promise<RefreshResult> {
  const cached = await loadCachedDetails(env, loans.map(vestaIdOfLoan));
  if (!cached.available) return { available: false, why: cached.why, stale: 0, fetched: 0, calls: 0, errors: [] };
  const events = await recentEvents(env).catch(() => new Map<string, string>());
  const todo = staleLoans(loans, cached.byId, events);
  const began = Date.now();
  let next = 0;
  let fetched = 0;
  let calls = 0;
  const errors: string[] = [];
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (next < todo.length && Date.now() - began < budgetMs) {
        const { loan } = todo[next++];
        const id = vestaIdOfLoan(loan);
        calls += 2;
        try {
          const enc = encodeURIComponent(id);
          const [v, conds] = await Promise.all([getJson(`/loans/${enc}`, env), getJson(`/loans/${enc}/objective-conditions`, env)]);
          await saveCachedDetail(env, id, v, conds, loan.vestaUpdatedAt ?? null);
          fetched++;
        } catch (e) {
          errors.push(`${loan.name}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    }),
  );
  return { available: true, why: null, stale: todo.length, fetched, calls, errors: errors.slice(0, 5) };
}
