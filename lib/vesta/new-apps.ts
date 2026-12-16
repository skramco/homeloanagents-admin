/**
 * New-application check, every 5 minutes: one Vesta call.
 *
 * The full pipeline sync runs every 30 minutes, so a new application used to wait up to 40
 * minutes (sync, then the drafter) before its welcome email reached the Inbox. This reads only
 * the 10 most recently updated loans in the HLA view (sorted by "Last updated", newest first),
 * and for any loan the last sync didn't have it saves the loan, fetches its details and drafts
 * its emails (welcome, details request) right away. It also adds the loan to the saved copy, so
 * the pipeline and loan pages show it before the next full sync.
 */

import type { Loan } from "../types";
import type { VestaEnv } from "./config";
import { loadVestaPipelineFor } from "./pipeline";
import { loadMeta, saveMeta } from "./sync";
import { saveHlaLoans } from "../hla-loans";
import { refreshDetails } from "./loan-cache";
import { cachedContexts, contextsFor, draftsForContexts } from "../drafts";
import { loadStoredDrafts, saveDrafts } from "../draft-store";
import { activeLoan } from "../tasks/stages";

/** "Last updated" in Vesta's pipeline views (the same id in every view). VESTA_LAST_UPDATED_COLUMN_ID overrides it. */
export const LAST_UPDATED_COLUMN = () => process.env.VESTA_LAST_UPDATED_COLUMN_ID || "e0ddf638-3b4e-5a67-af63-2916260bde30";

const idOf = (l: Loan) => l.id.replace(/^v-/, "").toLowerCase();

export type NewAppsResult = { ok: boolean; checked: number; added: string[]; drafted: number; vestaCalls: number; error: string | null };

/** With `force` (the "Check now" button), every active loan among the 10 is redrafted, drafted today or not. */
export async function checkNewApplications(env: VestaEnv, opts: { force?: boolean } = {}): Promise<NewAppsResult> {
  const recent = await loadVestaPipelineFor(env, { sort: { columnId: LAST_UPDATED_COLUMN(), direction: "Descending" }, limit: 10, maxPages: 1 });
  let vestaCalls = 1;
  if (recent.error) return { ok: false, checked: 0, added: [], drafted: 0, vestaCalls, error: recent.error };
  const meta = await loadMeta(env);
  const known = new Set(meta?.ids ?? []);
  const stored = await loadStoredDrafts(env, recent.loans.map((l) => l.id));
  // New to the admin, or active but not drafted yet today (e.g. the drafter hasn't reached it).
  const fresh = recent.loans.filter((l) => activeLoan(l) && (opts.force || !known.has(idOf(l)) || (stored.available && !stored.loans.has(l.id))));
  if (!fresh.length) return { ok: true, checked: recent.loans.length, added: [], drafted: 0, vestaCalls, error: null };

  const saved = await saveHlaLoans(env, fresh);
  if (!saved.ok) return { ok: false, checked: recent.loans.length, added: [], drafted: 0, vestaCalls, error: saved.error };
  const added = fresh.filter((l) => !known.has(idOf(l))).map(idOf);
  if (meta && added.length) await saveMeta(env, { ...meta, ids: [...added, ...meta.ids], total: (meta.total ?? meta.ids.length) + added.length });

  const details = await refreshDetails(env, fresh, 15_000).catch(() => null);
  vestaCalls += details?.calls ?? 0;
  const contexts = (await cachedContexts(fresh, env))?.contexts ?? (await contextsFor(fresh, env)).contexts;
  if (!details?.available) vestaCalls += fresh.length * 2;
  if (!contexts.length || !stored.available) return { ok: true, checked: recent.loans.length, added, drafted: 0, vestaCalls, error: stored.available ? null : stored.why };
  const err = await saveDrafts(env, contexts.map((c) => c.loan.id), await draftsForContexts(contexts, env));
  return { ok: !err, checked: recent.loans.length, added, drafted: err ? 0 : contexts.length, vestaCalls, error: err };
}
