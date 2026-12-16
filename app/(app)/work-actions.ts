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
import { AUS_ENGINES, creditPullBody, JOB_PATH, jobText, type JobKind, employmentIncomeBody, FIELD_BY_KEY, parseField, patchPath, readWorkData, type FieldScope, type WorkValue } from "@/lib/vesta/work";
import { stageMoveBot, stageRole } from "@/lib/tasks/stage-move";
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

export type Assignee = { id: string; name: string };
export type StageAssignees = { ok: true; role: string | null; current: Assignee | null; people: Assignee[] } | { ok: false; error: string };

type VestaUser = { id?: string; fullName?: string; firstName?: string; lastName?: string; userStatus?: string; roles?: unknown[] };
const userName = (u: VestaUser) => u.fullName || [u.firstName, u.lastName].filter(Boolean).join(" ") || u.id || "Unknown";

async function roleId(role: string, env: Awaited<ReturnType<typeof currentVestaEnv>>): Promise<string | null> {
  const roles = (await getJson("/admin-config/roles", env)) as { id?: string; name?: string }[];
  return (Array.isArray(roles) ? roles : []).find((r) => r.name === role)?.id ?? null;
}

/** Who can be the primary assignee for the role a stage needs (Processor for Processing, and so on). */
export async function loadStageAssignees(loanRef: string, stage: string): Promise<StageAssignees> {
  const role = stageRole(stage);
  if (!role) return { ok: true, role: null, current: null, people: [] };
  const person = await who();
  const vestaId = vestaIdOf(loanRef);
  if (!person || !vestaId) return { ok: false, error: "Your session ended. Sign in again." };
  const env = await currentVestaEnv();
  try {
    const [users, assigned, rid] = await Promise.all([
      getJson("/users?pageSize=200", env) as Promise<VestaUser[]>,
      getJson(`/loans/${encodeURIComponent(vestaId)}/assigned-users`, env) as Promise<{ primaryRoleAssignees?: { roleId?: string; roleName?: string; userId?: string }[] }>,
      roleId(role, env),
    ]);
    const all = Array.isArray(users) ? users : [];
    const people = all
      .filter((u) => u.id && u.userStatus !== "Deactivated" && (u.roles ?? []).some((r) => (typeof r === "string" ? r : (r as { name?: string })?.name) === role))
      .map((u) => ({ id: u.id!, name: userName(u) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const cur = (assigned?.primaryRoleAssignees ?? []).find((a) => a.roleId === rid || a.roleName === role);
    const current = cur?.userId ? { id: cur.userId, name: userName(all.find((u) => u.id === cur.userId) ?? { id: cur.userId }) } : null;
    return { ok: true, role, current, people };
  } catch (e) {
    return { ok: false, error: `Couldn't read Vesta users: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/**
 * Moves the loan to another Vesta stage now (a person's own move, so no bot plan). Stages that
 * need a role (Processing needs a Processor) first make the chosen person its primary assignee.
 */
export async function moveStageNow(loanRef: string, to: string, assigneeId?: string): Promise<WorkResult> {
  const s = await setup(loanRef);
  if ("error" in s) return { ok: false, error: s.error! };
  const stage = to.trim();
  if (!stage || !stageMoveBot(stage)) return { ok: false, error: "Canceling, withdrawing or declining a loan is done in Vesta, with its adverse-action steps." };
  const listed = Array.isArray(s.loan.loanStages) ? (s.loan.loanStages as { templateName?: string }[]).map((x) => x.templateName) : [];
  if (listed.length && !listed.includes(stage)) return { ok: false, error: `Vesta doesn't list a ${stage} stage for this loan.` };
  const role = stageRole(stage);
  let assigned = "";
  if (role && assigneeId) {
    if (!/^[0-9a-f-]{36}$/i.test(assigneeId)) return { ok: false, error: `Pick the ${role}.` };
    const rid = await roleId(role, s.env).catch(() => null);
    if (!rid) return { ok: false, error: `Vesta has no ${role} role.` };
    const a = await vestaAsPerson({ person: s.person, env: s.env, loanRef, method: "POST", path: `/loans/${encodeURIComponent(s.vestaId)}/assigned-users`, body: { userId: assigneeId, primaryAssigneeRoleIds: [rid] }, what: `assign ${role}` });
    if (!a.ok) return { ok: false, error: `Couldn't assign the ${role}: ${a.error}` };
    assigned = ` with the ${role} assigned`;
  }
  const r = await vestaAsPerson({ person: s.person, env: s.env, loanRef, method: "PUT", path: `/loans/${encodeURIComponent(s.vestaId)}/loan-stage`, body: { loanStageTemplateName: stage }, what: `move stage to ${stage}` });
  if (!r.ok) return { ok: false, error: role && !assigneeId ? `${r.error} ${stage} needs a ${role}: pick one and try again.` : r.error };
  return refresh(loanRef, `Moved to ${stage} in Vesta${assigned}.`);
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

export type AusResult = { ok: true; note: string; jobId: string } | { ok: false; error: string };

/** Submits the loan to DU or LPA. Returns the job; the page then checks it until it finishes. */
export async function runAus(loanRef: string, engine: string): Promise<AusResult> {
  const s = await setup(loanRef);
  if ("error" in s) return { ok: false, error: s.error! };
  const e = AUS_ENGINES.find((x) => x.value === engine);
  if (!e) return { ok: false, error: "Pick DU or LPA." };
  const r = await vestaAsPerson({ person: s.person, env: s.env, loanRef, templateId: "SU-08", method: "POST", path: `/loans/${encodeURIComponent(s.vestaId)}/aus`, body: { underwritingEngine: e.value, submittingPartyType: "Lender" }, what: `run ${e.label}` });
  if (!r.ok) return { ok: false, error: `${r.error} Vesta gives no reason for this one; it usually means the loan needs credit pulled first.` };
  const jobId = typeof r.data === "string" ? r.data : "";
  return jobId ? { ok: true, note: `${e.label} submitted.`, jobId } : { ok: false, error: "Vesta took the request but returned no job to follow. Check AUS in Vesta." };
}

export type JobStart = AusResult;

/** Pulls tri-merge credit for every borrower through Factual Data. The click confirms the borrower authorized it. */
export async function pullCredit(loanRef: string, pullType: "Hard" | "Soft", consent: "Verbal" | "Written" | "Electronic"): Promise<JobStart> {
  const s = await setup(loanRef);
  if ("error" in s) return { ok: false, error: s.error! };
  if (pullType !== "Hard" && pullType !== "Soft") return { ok: false, error: "Pick a hard or soft pull." };
  if (!["Verbal", "Written", "Electronic"].includes(consent)) return { ok: false, error: "Say how the borrower authorized the pull." };
  if (!s.work.borrowerIds.length) return { ok: false, error: "The loan has no borrower in Vesta yet." };
  const r = await vestaAsPerson({ person: s.person, env: s.env, loanRef, templateId: "SU-06", method: "POST", path: `/loans/${encodeURIComponent(s.vestaId)}/credit`, body: creditPullBody(s.work.borrowerIds, pullType, consent), what: `pull ${pullType.toLowerCase()} credit` });
  if (!r.ok) return { ok: false, error: r.error };
  const jobId = typeof r.data === "string" ? r.data : "";
  return jobId ? { ok: true, note: `${pullType} credit requested from Factual Data.`, jobId } : { ok: false, error: "Vesta took the request but returned no job to follow. Check credit in Vesta." };
}

/** Where an AUS run or credit pull stands. A finished credit pull marks SU-06 done. */
export async function checkJob(loanRef: string, kind: JobKind, jobId: string): Promise<{ done: boolean; ok: boolean; text: string }> {
  const vestaId = vestaIdOf(loanRef);
  const person = await who();
  if (!person || !vestaId || !/^[0-9a-f-]{36}$/i.test(jobId) || !(kind in JOB_PATH)) return { done: true, ok: false, text: "Your session ended. Sign in again." };
  const env = await currentVestaEnv();
  try {
    const out = jobText(kind, await getJson(`/loans/${encodeURIComponent(vestaId)}/${JOB_PATH[kind]}/${encodeURIComponent(jobId)}`, env));
    const closes: Partial<Record<JobKind, [string, string]>> = {
      credit: ["SU-06", `Tri-merge credit pulled through Factual Data (job ${jobId.slice(0, 8)})`],
      aus: ["SU-08", `AUS finished (job ${jobId.slice(0, 8)}); findings in Vesta`],
      "disclosure-send": ["DS-03", `Disclosures sent to the borrower through DocMagic (job ${jobId.slice(0, 8)})`],
    };
    const close = closes[kind];
    if (out.done && out.ok && close) {
      const [task, evidence] = close;
      await recordTask(
        loanRef,
        task,
        { manual_status: "done", completed_at: new Date().toISOString(), completed_by: person, completed_by_kind: "person", completed_via: "vesta_api", acting_vesta_user: null, evidence_ref: evidence, reopened_reason: null },
        { kind: "status", actor: person, detail: { to: "done", done_by: "person", via: "vesta_api", from: "loan page", job: jobId } },
      );
    }
    if (out.done) revalidatePath(`/loans/${loanRef}`);
    return out;
  } catch (e) {
    return { done: true, ok: false, text: `Couldn't read the job: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** Where an AUS job stands. */
export async function checkAus(loanRef: string, jobId: string): Promise<{ done: boolean; ok: boolean; text: string }> {
  return checkJob(loanRef, "aus", jobId);
}
