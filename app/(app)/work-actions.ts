"use server";

/**
 * The "work the loan" tab: a person updates the Vesta loan from the admin. Each action reads the
 * live loan first, so it always writes against what Vesta has now.
 */

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { SESSION_COOKIE, verifySessionValue } from "@/lib/session";
import { currentVestaEnv } from "@/lib/vesta/config";
import { getJson } from "@/lib/vesta/loan";
import { vestaAsPerson } from "@/lib/vesta/person-write";
import { AUS_ENGINES, employmentIncomeBody, FIELD_BY_KEY, parseField, patchPath, readWorkData, type FieldScope, type WorkValue } from "@/lib/vesta/work";
import { stageMoveBot } from "@/lib/tasks/stage-move";
import { recordTask } from "@/lib/tasks/store";

export type WorkResult = { ok: true; note: string } | { ok: false; error: string };

async function who(): Promise<string | null> {
  return (await verifySessionValue((await cookies()).get(SESSION_COOKIE)?.value))?.name ?? null;
}

const vestaIdOf = (loanRef: string) => (/^v-[0-9a-f-]{36}$/i.test(loanRef) ? loanRef.slice(2).toLowerCase() : null);

async function setup(loanRef: string) {
  const person = await who();
  if (!person) return { error: "Your session ended. Sign in again." } as const;
  const vestaId = vestaIdOf(loanRef);
  if (!vestaId) return { error: "This isn't a Vesta loan." } as const;
  const env = await currentVestaEnv();
  const raw = await getJson(`/loans/${encodeURIComponent(vestaId)}`, env).catch((e: Error) => e);
  if (raw instanceof Error) return { error: `Couldn't read the loan from Vesta: ${raw.message}` } as const;
  const loan = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return { person, vestaId, env, loan, work: readWorkData(vestaId, loan) } as const;
}

const refresh = (loanRef: string, note: string): WorkResult => {
  revalidatePath(`/loans/${loanRef}`);
  return { ok: true, note };
};

/** Saves the changed fields of one section (borrower, property or loan) in one Vesta call. */
export async function saveWorkFields(loanRef: string, scope: FieldScope, changes: Record<string, string>): Promise<WorkResult> {
  const s = await setup(loanRef);
  if ("error" in s) return { ok: false, error: s.error! };
  const body: Record<string, WorkValue> = {};
  for (const [key, raw] of Object.entries(changes)) {
    const f = FIELD_BY_KEY.get(`${scope}.${key}`);
    if (!f) return { ok: false, error: `Unknown field: ${key}` };
    const p = parseField(f, raw);
    if (!p.ok) return { ok: false, error: p.error };
    if (s.work.values[`${scope}.${key}`] === String(p.value ?? "")) continue;
    if (p.value === null) return { ok: false, error: `${f.label} can't be cleared from here. Change it in Vesta.` };
    body[key] = p.value;
  }
  if (!Object.keys(body).length) return { ok: true, note: "Nothing changed." };
  const path = patchPath(scope, s.vestaId, s.work.borrowerId);
  if (!path) return { ok: false, error: "The loan has no borrower in Vesta yet." };
  const r = await vestaAsPerson({ person: s.person, env: s.env, loanRef, method: "PATCH", path, body, what: `edit ${scope}` });
  if (!r.ok) return { ok: false, error: r.error };
  const labels = Object.keys(body).map((k) => FIELD_BY_KEY.get(`${scope}.${k}`)?.label ?? k);
  return refresh(loanRef, `Saved to Vesta: ${labels.join(", ")}.`);
}

/** Adds an employment income (stated monthly base pay) for the first borrower. */
export async function addIncome(loanRef: string, employer: string, monthly: string): Promise<WorkResult> {
  const s = await setup(loanRef);
  if ("error" in s) return { ok: false, error: s.error! };
  if (!s.work.borrowerId) return { ok: false, error: "The loan has no borrower in Vesta yet." };
  const name = employer.trim();
  const amount = Number(monthly.replace(/[$,\s]/g, ""));
  if (!name || name.length > 100) return { ok: false, error: "Add the employer's name." };
  if (!Number.isFinite(amount) || amount <= 0 || amount > 10_000_000) return { ok: false, error: "Add the monthly base pay in dollars." };
  const r = await vestaAsPerson({ person: s.person, env: s.env, loanRef, method: "POST", path: `/loans/${encodeURIComponent(s.vestaId)}/incomes`, body: employmentIncomeBody(s.work.borrowerId, name, Math.round(amount * 100) / 100), what: "add income" });
  return r.ok ? refresh(loanRef, `Added ${name}, $${amount.toLocaleString("en-US")} a month.`) : { ok: false, error: r.error };
}

/** Moves the loan to another Vesta stage now (a person's own move, so no bot plan). */
export async function moveStageNow(loanRef: string, to: string): Promise<WorkResult> {
  const s = await setup(loanRef);
  if ("error" in s) return { ok: false, error: s.error! };
  const stage = to.trim();
  if (!stage || !stageMoveBot(stage)) return { ok: false, error: "Canceling, withdrawing or declining a loan is done in Vesta, with its adverse-action steps." };
  const listed = Array.isArray(s.loan.loanStages) ? (s.loan.loanStages as { templateName?: string }[]).map((x) => x.templateName) : [];
  if (listed.length && !listed.includes(stage)) return { ok: false, error: `Vesta doesn't list a ${stage} stage for this loan.` };
  const r = await vestaAsPerson({ person: s.person, env: s.env, loanRef, method: "PUT", path: `/loans/${encodeURIComponent(s.vestaId)}/loan-stage`, body: { loanStageTemplateName: stage }, what: `move stage to ${stage}` });
  return r.ok ? refresh(loanRef, `Moved to ${stage} in Vesta.`) : { ok: false, error: r.error };
}

/** Records the borrower's E-SIGN consent in Vesta and marks SU-04 done. */
export async function recordEconsent(loanRef: string, method: "Electronic" | "Verbal"): Promise<WorkResult> {
  const s = await setup(loanRef);
  if ("error" in s) return { ok: false, error: s.error! };
  if (method !== "Electronic" && method !== "Verbal") return { ok: false, error: "Say how the consent was given." };
  const email = s.work.values["borrower.emailAddress"];
  if (!s.work.borrowerId || !email) return { ok: false, error: "The borrower needs an email in Vesta first." };
  const r = await vestaAsPerson({
    person: s.person,
    env: s.env,
    loanRef,
    templateId: "SU-04",
    method: "POST",
    path: `/loans/${encodeURIComponent(s.vestaId)}/borrowers/${encodeURIComponent(s.work.borrowerId)}/econsent`,
    body: { econsentCaptureMethod: method, econsentEmail: email, econsentStatus: "Accept" },
    what: "record eConsent",
  });
  if (!r.ok) return { ok: false, error: r.error };
  const at = new Date().toISOString();
  await recordTask(
    loanRef,
    "SU-04",
    { manual_status: "done", completed_at: at, completed_by: s.person, completed_by_kind: "person", completed_via: "vesta_api", acting_vesta_user: null, evidence_ref: `eConsent (${method.toLowerCase()}) recorded in Vesta for ${email}`, reopened_reason: null },
    { kind: "status", actor: s.person, detail: { to: "done", done_by: "person", via: "vesta_api", from: "work tab" } },
  );
  return refresh(loanRef, `eConsent recorded in Vesta (${method.toLowerCase()}). SU-04 is done.`);
}

/** Submits the loan to DU or LPA. The findings show in Vesta when the run finishes. */
export async function runAus(loanRef: string, engine: string): Promise<WorkResult> {
  const s = await setup(loanRef);
  if ("error" in s) return { ok: false, error: s.error! };
  const e = AUS_ENGINES.find((x) => x.value === engine);
  if (!e) return { ok: false, error: "Pick DU or LPA." };
  const r = await vestaAsPerson({ person: s.person, env: s.env, loanRef, templateId: "SU-08", method: "POST", path: `/loans/${encodeURIComponent(s.vestaId)}/aus`, body: { underwritingEngine: e.value, submittingPartyType: "Lender" }, what: `run ${e.label}` });
  return r.ok ? refresh(loanRef, `${e.label} submitted. Findings show in Vesta when the run finishes; then mark SU-08 done.`) : { ok: false, error: r.error };
}
