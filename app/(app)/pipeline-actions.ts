"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { SESSION_COOKIE, verifySessionValue } from "@/lib/session";
import { currentVestaEnv } from "@/lib/vesta/config";
import { syncPipeline } from "@/lib/vesta/sync";
import { checkNewApplications } from "@/lib/vesta/new-apps";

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

/**
 * "Check for new applications now": the 5-minute new-application check, run on demand (mainly for
 * testing). Reads the 10 most recently updated loans and redrafts every active one, so a test
 * application's welcome email shows in the Inbox right away. One Vesta call, plus details for new loans.
 */
export async function checkNewAppsAction(): Promise<RefreshResult> {
  const s = await verifySessionValue((await cookies()).get(SESSION_COOKIE)?.value);
  if (!s) return { ok: false, error: "Sign in again." };
  const r = await checkNewApplications(await currentVestaEnv(), { force: true });
  if (!r.ok) return { ok: false, error: r.error ?? "The check failed." };
  revalidatePath("/", "layout");
  return {
    ok: true,
    note: `Checked the ${r.checked} latest loans: ${r.added.length ? `${r.added.length} new, ` : "no new ones, "}${r.drafted} drafted.${r.error ? ` ${r.error}` : ""}`,
  };
}
