"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { SESSION_COOKIE, verifySessionValue } from "@/lib/session";
import { ROLES } from "@/lib/sample-data";
import { setLoanOwner } from "@/lib/tracking";
import { currentVestaEnv } from "@/lib/vesta/config";
import { DEFAULT_TARGETS, saveTargets, type Targets } from "@/lib/tasks/targets";

export type LoanActionResult = { ok: true } | { ok: false; error: string };

async function who(): Promise<string | null> {
  const s = await verifySessionValue((await cookies()).get(SESSION_COOKIE)?.value);
  return s?.name ?? null;
}

/** Assigns a loan to a person, or back to the default owner with an empty value. */
export async function setOwnerAction(loanRef: string, owner: string): Promise<LoanActionResult> {
  const by = await who();
  if (!by) return { ok: false, error: "Sign in again." };
  if (owner && !(ROLES as string[]).includes(owner)) return { ok: false, error: "Pick someone from the list." };
  if (!loanRef.startsWith("v-")) return { ok: false, error: "Only Vesta loans can be assigned." };
  const err = await setLoanOwner(await currentVestaEnv(), loanRef.slice(2), owner || null, by);
  if (err) return { ok: false, error: err };
  revalidatePath(`/loans/${loanRef}`);
  revalidatePath("/loans");
  revalidatePath("/");
  return { ok: true };
}

/** Saves the stage and status targets (Mark or Lorinn). */
export async function saveTargetsAction(t: Targets): Promise<LoanActionResult> {
  const by = await who();
  if (by !== "Mark" && by !== "Lorinn") return { ok: false, error: "Only Mark or Lorinn can change targets." };
  const clean: Targets = {
    stages: Object.fromEntries(Object.keys(DEFAULT_TARGETS.stages).map((k) => [k, Math.max(1, Math.min(60, Math.round(Number(t.stages[k] ?? DEFAULT_TARGETS.stages[k]))))])),
    statuses: Object.fromEntries(Object.keys(DEFAULT_TARGETS.statuses).map((k) => [k, Math.max(1, Math.min(30, Math.round(Number(t.statuses[k as keyof Targets["statuses"]] ?? 3))))])),
    decisionHours: Math.max(1, Math.min(168, Math.round(Number(t.decisionHours) || DEFAULT_TARGETS.decisionHours))),
  };
  const err = await saveTargets(clean, by);
  if (err) return { ok: false, error: err };
  revalidatePath("/", "layout");
  return { ok: true };
}
