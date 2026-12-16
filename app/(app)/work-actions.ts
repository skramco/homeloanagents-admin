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
import { TASK_ACTIONS } from "@/lib/tasks/task-kinds";
import { keepLeadSource } from "@/lib/welcome-run";
import { HLA_LEAD_SOURCE, pricingLeadSource } from "@/lib/welcome-state";
import { addressBody, appGaps, parseAddress, parseSsn, secureEmail, ssnBody, type Address } from "@/lib/app-gaps";
import { LINK_DAYS_TEXT, secureDraftId, secureLink } from "@/lib/secure-link";
import { VESTA_PROD_ROLES } from "@/lib/vesta/config";
import type { Draft } from "@/lib/drafts";
type Json = Record<string, unknown>;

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

// ---------- Income, assets and mortgage insurance through UFF's vendors ----------

const INCOME_TYPES = ["InstantPull", "Credentials"] as const;

/** Orders income verification (Truv or AccountChek) for every borrower. Reaches the borrower, so a person's click only. */
export async function orderIncome(loanRef: string, vendor: string, requestType: string): Promise<JobStart> {
  const s = await setup(loanRef);
  if ("error" in s) return { ok: false, error: s.error! };
  if (!TASK_ACTIONS["PR-09"].vendors?.includes(vendor)) return { ok: false, error: "Pick Truv or AccountChek." };
  if (!(INCOME_TYPES as readonly string[]).includes(requestType)) return { ok: false, error: "Pick how the borrower verifies." };
  if (!s.work.borrowerIds.length) return { ok: false, error: "The loan has no borrower in Vesta yet." };
  const incomeIds = s.work.incomes.map((i) => i.id).filter(Boolean);
  if (requestType === "Credentials" && !incomeIds.length) return { ok: false, error: "Payroll login needs an employer income on the loan first." };
  const targets = s.work.borrowerIds.map((borrowerId, i) => (requestType === "Credentials" && i === 0 ? { borrowerId, incomeIds } : { borrowerId }));
  const r = await vestaAsPerson({ person: s.person, env: s.env, loanRef, templateId: "PR-09", method: "POST", path: `/loans/${encodeURIComponent(s.vestaId)}/income-verification/order`, body: { vendor, requestType, targets }, what: `order income verification from ${vendor}` });
  if (!r.ok) return { ok: false, error: r.error };
  const jobId = typeof r.data === "string" ? r.data : "";
  return jobId ? { ok: true, note: `Income verification ordered from ${vendor}.`, jobId } : { ok: false, error: "Vesta took the order but returned no job to follow." };
}

/** Orders asset verification (AccountChek or Truv) for every borrower. Reaches the borrower, so a person's click only. */
export async function orderAssets(loanRef: string, vendor: string): Promise<JobStart> {
  const s = await setup(loanRef);
  if ("error" in s) return { ok: false, error: s.error! };
  if (!TASK_ACTIONS["PR-12"].vendors?.includes(vendor)) return { ok: false, error: "Pick AccountChek or Truv." };
  if (!s.work.borrowerIds.length) return { ok: false, error: "The loan has no borrower in Vesta yet." };
  const r = await vestaAsPerson({ person: s.person, env: s.env, loanRef, templateId: "PR-12", method: "POST", path: `/loans/${encodeURIComponent(s.vestaId)}/asset-verification/order`, body: { vendor, borrowerIds: s.work.borrowerIds }, what: `order asset verification from ${vendor}` });
  if (!r.ok) return { ok: false, error: r.error };
  const jobId = typeof r.data === "string" ? r.data : "";
  return jobId ? { ok: true, note: `Asset verification ordered from ${vendor}.`, jobId } : { ok: false, error: "Vesta took the order but returned no job to follow." };
}

export type VerificationOrder = { provider: string; status: string; type: string; at: string };

/** The loan's income or asset orders so far, newest first. */
export async function listVerificationOrders(loanRef: string, what: "income" | "assets"): Promise<{ ok: true; orders: VerificationOrder[] } | { ok: false; error: string }> {
  const vestaId = vestaIdOf(loanRef);
  if (!(await who()) || !vestaId) return { ok: false, error: "Your session ended. Sign in again." };
  try {
    const rows = await getJson(`/loans/${encodeURIComponent(vestaId)}/${what === "income" ? "income" : "asset"}-verification/orders`, await currentVestaEnv());
    const orders = (Array.isArray(rows) ? (rows as Record<string, unknown>[]) : []).map((o) => ({ provider: String(o.provider ?? ""), status: String(o.orderStatus ?? ""), type: String(o.requestType ?? ""), at: String(o.orderedDateTime ?? "") }));
    return { ok: true, orders: orders.sort((a, b) => b.at.localeCompare(a.at)) };
  } catch (e) {
    return { ok: false, error: `Couldn't read the orders: ${e instanceof Error ? e.message : String(e)}` };
  }
}

export type MiQuoteRow = { id: string; provider: string; plan: string; monthly: number | null; upfront: number | null; coverage: number | null; expires: string };
export type MiQuotes = { ok: true; quotes: MiQuoteRow[]; problems: string[] } | { ok: false; error: string };

const PLANS = ["Monthly", "SinglePremium", "SplitPremium", "Annual"];

/** Asks Vesta for MI quotes (Enact is UFF's MI company). Nothing is ordered. */
export async function miQuotes(loanRef: string, plan: string): Promise<MiQuotes> {
  const s = await setup(loanRef);
  if ("error" in s) return { ok: false, error: s.error! };
  if (!PLANS.includes(plan)) return { ok: false, error: "Pick a premium plan." };
  const body = { premiumPlan: plan, premiumPaidBy: "Borrower", renewalType: "Constant", premiumAtClosing: plan !== "Monthly", isRefundable: false, isPremiumFinanced: false };
  const r = await vestaAsPerson({ person: s.person, env: s.env, loanRef, templateId: "UW-11", method: "POST", path: `/loans/${encodeURIComponent(s.vestaId)}/mi/view-quotes`, body, what: `get ${plan} MI quotes` });
  if (!r.ok) return { ok: false, error: r.error };
  const d = (r.data && typeof r.data === "object" ? r.data : {}) as { quotes?: Record<string, unknown>[]; providerErrorMessages?: Record<string, string[]> | null };
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const quotes = (d.quotes ?? []).map((q) => {
    const sched = Array.isArray(q.miPremiumSchedule) ? (q.miPremiumSchedule as Record<string, unknown>[]) : [];
    return { id: String(q.id ?? ""), provider: String(q.provider ?? ""), plan: String(q.premiumPlan ?? plan), monthly: num(sched[0]?.premiumAmount), upfront: num(q.upfrontPayment), coverage: num(q.coveragePercent), expires: String(q.expiration ?? "") };
  });
  const problems = Object.entries(d.providerErrorMessages ?? {}).map(([p, m]) => `${p}: ${(m ?? []).join("; ")}`);
  return { ok: true, quotes, problems };
}

/** Picks an MI quote and places the MI order with that company. */
export async function orderMi(loanRef: string, quoteId: string, orderType: "Delegated" | "NonDelegated"): Promise<WorkResult> {
  const s = await setup(loanRef);
  if ("error" in s) return { ok: false, error: s.error! };
  if (!/^[0-9a-f-]{36}$/i.test(quoteId)) return { ok: false, error: "Pick a quote first." };
  if (orderType !== "Delegated" && orderType !== "NonDelegated") return { ok: false, error: "Pick delegated or non-delegated." };
  const base = `/loans/${encodeURIComponent(s.vestaId)}/mi`;
  // Selecting a pricing quote once wiped the pricing lead source; keep it (Mark's MUST rule).
  const keep = pricingLeadSource(s.loan as Json) ?? HLA_LEAD_SOURCE();
  const putBack = (body: Json) => vestaAsPerson({ person: s.person, env: s.env, loanRef, templateId: "UW-11", method: "PATCH", path: `/loans/${encodeURIComponent(s.vestaId)}`, body, what: "keep the pricing lead source" });
  const sel = await vestaAsPerson({ person: s.person, env: s.env, loanRef, templateId: "UW-11", method: "PUT", path: `${base}/select-quote/${encodeURIComponent(quoteId)}`, what: "select the MI quote" });
  if (!sel.ok) return { ok: false, error: `Vesta didn't take the quote: ${sel.error}` };
  const r = await vestaAsPerson({ person: s.person, env: s.env, loanRef, templateId: "UW-11", method: "POST", path: `${base}/order`, body: { orderType, quoteId }, what: `place a ${orderType.toLowerCase()} MI order` });
  const lead = await keepLeadSource(s.env, s.vestaId, keep, putBack);
  if (!r.ok) return { ok: false, error: `The quote is selected, but the order failed: ${r.error}${lead ? ` ${lead}` : ""}` };
  if (lead) return { ok: false, error: `MI ordered, but ${lead}` };
  return refresh(loanRef, "MI ordered. The certificate lands on the loan in Vesta; click Done once it's in.");
}

// ── SSN and property address (Mark, 2026-12-16): filled here or by the borrower's secure link ──

/** Saves the borrower's SSN to Vesta. The admin never keeps it: the log shows the last 4 only. */
export async function saveSsn(loanRef: string, raw: string): Promise<WorkResult> {
  const s = await setup(loanRef);
  if ("error" in s) return { ok: false, error: s.error! };
  if (!s.work.borrowerId) return { ok: false, error: "The loan has no borrower in Vesta yet." };
  const p = parseSsn(raw);
  if (!p.ok) return { ok: false, error: p.error };
  const last4 = p.value.slice(-4);
  const r = await vestaAsPerson({ person: s.person, env: s.env, loanRef, method: "PATCH", path: `/loans/${encodeURIComponent(s.vestaId)}/borrowers/${encodeURIComponent(s.work.borrowerId)}`, body: ssnBody(p), logBody: { taxIdentifier: `•••-••-${last4}` }, what: "save SSN" });
  return r.ok ? refresh(loanRef, `Saved to Vesta: SSN ending ${last4}.`) : { ok: false, error: r.error.replace(/\d{3}-?\d{2}-?\d{4}/g, "[SSN]") };
}

export async function saveAddress(loanRef: string, a: Address): Promise<WorkResult> {
  const s = await setup(loanRef);
  if ("error" in s) return { ok: false, error: s.error! };
  const p = parseAddress(a);
  if (!p.ok) return { ok: false, error: p.error };
  const r = await vestaAsPerson({ person: s.person, env: s.env, loanRef, method: "PATCH", path: `/loans/${encodeURIComponent(s.vestaId)}/subject-property`, body: addressBody(p.value), what: "save property address" });
  return r.ok ? refresh(loanRef, `Saved to Vesta: ${p.value.line}, ${p.value.city}, ${p.value.state} ${p.value.zip}.`) : { ok: false, error: r.error };
}

/**
 * Drafts the secure-link email for what the application is missing. Nothing is sent here: the
 * draft shows on the loan page and goes out only when a person clicks Approve and send.
 */
export async function secureLinkDraft(loanRef: string): Promise<{ ok: true; draft: Draft } | { ok: false; error: string }> {
  const s = await setup(loanRef);
  if ("error" in s) return { ok: false, error: s.error! };
  if (s.env === "prod" && !VESTA_PROD_ROLES.includes(s.person)) return { ok: false, error: "Only Mark can send the secure link on a PROD loan." };
  const gaps = appGaps(s.loan);
  if (!gaps.length) return { ok: false, error: "Vesta already has the SSN and the property address." };
  const b = Array.isArray(s.loan.borrowers) ? (s.loan.borrowers[0] as Json | undefined) : undefined;
  const email = typeof b?.emailAddress === "string" && b.emailAddress.includes("@") ? b.emailAddress.trim() : null;
  const first = typeof b?.firstName === "string" ? b.firstName.trim() : null;
  const link = secureLink(s.env, s.vestaId);
  const { subject, body } = secureEmail(first, gaps, link, LINK_DAYS_TEXT);
  const problem = !email ? "No borrower email in Vesta, so this can't be sent." : !link ? "The secure link can't be made: set BORROWER_LINK_SECRET (32+ characters) in Netlify." : null;
  const roles: Draft["reviewer"][] = ["Mark", "Processor 1", "Processor 2", "Lorinn"];
  return {
    ok: true,
    draft: {
      id: secureDraftId(s.vestaId, new Date().toISOString().slice(0, 10)),
      loanId: loanRef,
      taskType: "Details request",
      bot: "Intake",
      channel: "Email",
      reviewer: roles.includes(s.person as Draft["reviewer"]) ? (s.person as Draft["reviewer"]) : "Processor 1",
      to: email,
      subject,
      body,
      taskIds: ["SU-01"],
      ...(problem ? { monitor: "blocked" as const, note: problem } : { monitor: "passed" as const, note: `Secure link for: ${gaps.map((g) => (g === "ssn" ? "SSN" : "property address")).join(", ")}. Works for ${LINK_DAYS_TEXT}.` }),
    },
  };
}
