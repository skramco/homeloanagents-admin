"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { SESSION_COOKIE, verifySessionValue } from "@/lib/session";
import { currentVestaEnv } from "@/lib/vesta/config";
import { syncPipeline } from "@/lib/vesta/sync";

export type RefreshResult = { ok: true; note: string } | { ok: false; error: string };

/** Runs the pipeline sync now for the environment on screen (one Vesta call per 50 loans, plus changed loans). */
export async function refreshPipelineAction(): Promise<RefreshResult> {
  const s = await verifySessionValue((await cookies()).get(SESSION_COOKIE)?.value);
  if (!s) return { ok: false, error: "Sign in again." };
  const r = await syncPipeline(await currentVestaEnv(), { detailBudgetMs: 8_000 });
  if (!r.ok) return { ok: false, error: r.error ?? "The sync failed." };
  revalidatePath("/", "layout");
  const d = r.details;
  return {
    ok: true,
    note: `${r.loans} loan${r.loans === 1 ? "" : "s"} refreshed${d?.available ? `, details fetched for ${d.fetched} changed loan${d.fetched === 1 ? "" : "s"}${d.stale > d.fetched ? ` (${d.stale - d.fetched} more next sync)` : ""}` : ""}.`,
  };
}
