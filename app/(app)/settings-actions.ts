"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { SESSION_COOKIE, verifySessionValue } from "@/lib/session";
import { VESTA_PROD_ROLES, type VestaEnv } from "@/lib/vesta/config";
import { loadVestaPipelineFor } from "@/lib/vesta/pipeline";
import { backgroundVestaEnv, isGuid, saveViewSettings, type VestaViewSettings } from "@/lib/vesta/view-settings";
import { syncPipeline } from "@/lib/vesta/sync";

async function mark(): Promise<string | null> {
  const s = await verifySessionValue((await cookies()).get(SESSION_COOKIE)?.value);
  return s && VESTA_PROD_ROLES.includes(s.name) ? s.name : null;
}

const id = (s: string | undefined) => (s ?? "").trim();

function check(label: string, v: string): string | null {
  return v && !isGuid(v) ? `${label} should look like fbbb992f-7e0d-4e76-bc94-f8a4120bd905.` : null;
}

export type ViewTest =
  | { ok: true; total: number; columns: number; sample: { name: string; stage: string }[]; missing: string[] }
  | { ok: false; error: string };

// Columns the admin reads to place a loan; shown when a view lacks them.
const KEY_COLUMNS = ["Loan number", "Stage", "Primary borrower full name", "Subject property state", "Loan amount", "Last updated any"];

/** One page of a pipeline view (a single Vesta call), to check it before saving. */
export async function testViewAction(env: VestaEnv, pipelineViewId: string, sortColumnId: string): Promise<ViewTest> {
  if (!(await mark())) return { ok: false, error: "Only Mark can change the pipeline view." };
  const v = id(pipelineViewId);
  const s = id(sortColumnId);
  if (!v) return { ok: false, error: "Paste a view ID first." };
  const bad = check("The view ID", v) ?? check("The sort column ID", s);
  if (bad) return { ok: false, error: bad };
  const r = await loadVestaPipelineFor(env, { view: { pipelineViewId: v, sortColumnId: s }, maxPages: 1 });
  if (r.error) return { ok: false, error: r.error };
  const have = new Set(r.columns.map((c) => c.toLowerCase()));
  return {
    ok: true,
    total: r.total ?? r.loans.length,
    columns: r.columns.length,
    sample: r.loans.slice(0, 5).map((l) => ({ name: l.name, stage: l.vestaStage ?? "No stage" })),
    missing: KEY_COLUMNS.filter((c) => !have.has(c.toLowerCase())),
  };
}

export type SaveViewsResult = { ok: true } | { ok: false; error: string };

/** Saves the pipeline view per environment and the background jobs' environment (Mark only). */
export async function saveViewSettingsAction(input: {
  beta: { pipelineViewId: string; sortColumnId: string };
  prod: { pipelineViewId: string; sortColumnId: string };
  backgroundEnv: "" | VestaEnv;
}): Promise<SaveViewsResult> {
  const by = await mark();
  if (!by) return { ok: false, error: "Only Mark can change the pipeline view." };
  const v: VestaViewSettings = {
    beta: { pipelineViewId: id(input.beta.pipelineViewId) || undefined, sortColumnId: id(input.beta.sortColumnId) || undefined },
    prod: { pipelineViewId: id(input.prod.pipelineViewId) || undefined, sortColumnId: id(input.prod.sortColumnId) || undefined },
    backgroundEnv: input.backgroundEnv || undefined,
  };
  for (const [env, c] of [["BETA", v.beta], ["PROD", v.prod]] as const) {
    const bad = check(`The ${env} view ID`, c?.pipelineViewId ?? "") ?? check(`The ${env} sort column ID`, c?.sortColumnId ?? "");
    if (bad) return { ok: false, error: bad };
    if (c?.sortColumnId && !c.pipelineViewId) return { ok: false, error: `Add the ${env} view ID that the sort column belongs to.` };
  }
  const err = await saveViewSettings(v, by);
  if (err) return { ok: false, error: `Couldn't save: ${err}` };
  // Sync the background environment's view now, so pages read the new view's saved copy right away.
  await syncPipeline(await backgroundVestaEnv(), { detailBudgetMs: 8_000 }).catch(() => null);
  revalidatePath("/", "layout");
  return { ok: true };
}
