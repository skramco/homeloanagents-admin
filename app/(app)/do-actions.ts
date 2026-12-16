"use server";

/**
 * The loan page's task buttons: "Do it" (the bot does it now; the click is the OK) and the
 * "Always" switch (the bot does it every time; internal work only, Mark or Lorinn).
 */

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { SESSION_COOKIE, verifySessionValue } from "@/lib/session";
import { currentVestaEnv } from "@/lib/vesta/config";
import { vestaAsPerson } from "@/lib/vesta/person-write";
import { getJson } from "@/lib/vesta/loan";
import { draftNote, type NoteFacts } from "@/lib/note-draft";
import { autoBlocker, botDoTask, setAuto } from "@/lib/tasks/auto";
import { applyOverrides, emptyFacts } from "@/lib/tasks/facts";
import { buildChecklist, completionBlocker, signoffRoles, signoffRule } from "@/lib/tasks/engine";
import { OUTSIDE_ROLES, ROLE_PEOPLE } from "@/lib/tasks/people";
import { ROLE_LABEL } from "@/lib/tasks/map";
import { recordTaskEvent } from "@/lib/tasks/store";
import type { TaskTemplate } from "@/lib/tasks/map";
import { TEMPLATE_BY_ID } from "@/lib/tasks/map";
import { recordTask } from "@/lib/tasks/store";
import { NA_APPROVERS } from "@/lib/tasks/people";
import { loadBotSettings, loadLoanTaskState, loadSettings } from "@/lib/tasks/store";
import { TASK_ACTIONS, canAlways } from "@/lib/tasks/task-kinds";
import { deliveryNote, externalDeliveryBody, findDelivery } from "@/lib/tasks/delivery";
import { botCheck, type BotCheck } from "@/lib/tasks/bot-check";

export type DoResult = { ok: true; note: string } | { ok: false; error: string };

async function who(): Promise<string | null> {
  return (await verifySessionValue((await cookies()).get(SESSION_COOKIE)?.value))?.name ?? null;
}

async function checklistOf(loanRef: string) {
  const [state, settings] = await Promise.all([loadLoanTaskState(loanRef), loadSettings()]);
  return buildChecklist(applyOverrides(state.facts ?? emptyFacts(), state.overrides), state.rows, settings);
}

/** "Do it" for tasks a bot finishes without anything filled in: compliance runs. */
export async function doTaskAction(loanRef: string, templateId: string): Promise<DoResult> {
  const me = await who();
  if (!me) return { ok: false, error: "Your session ended. Sign in again." };
  if (!/^v-[0-9a-f-]{36}$/i.test(loanRef)) return { ok: false, error: "This isn't a Vesta loan." };
  const a = TASK_ACTIONS[templateId];
  if (!a || (a.kind !== "compliance" && a.kind !== "delivery")) return { ok: false, error: "Use the task's own panel for this one." };
  const [env, bots, checklist] = await Promise.all([currentVestaEnv(), loadBotSettings(), checklistOf(loanRef)]);
  const vestaId = loanRef.slice(2).toLowerCase();
  if (a.kind === "delivery") {
    if (!autoBlocker(templateId, bots, env)) {
      const r = await botDoTask({ loanRef, env, checklist, bots, templateId, person: me });
      revalidatePath(`/loans/${loanRef}`);
      return r.ok ? { ok: true, note: r.message } : { ok: false, error: r.message };
    }
    return checkDeliveryAsPerson(me, loanRef, templateId, checklist);
  }
  // The bot does it when it's set up; otherwise the person's click runs it under their own name.
  if (!autoBlocker(templateId, bots, env)) {
    const r = await botDoTask({ loanRef, env, checklist, bots, templateId, person: me });
    revalidatePath(`/loans/${loanRef}`);
    return r.ok ? { ok: true, note: r.message } : { ok: false, error: r.message };
  }
  const r = await vestaAsPerson({ person: me, env, loanRef, templateId, method: "PUT", path: `/loans/${encodeURIComponent(vestaId)}/compliance/run`, what: "run compliance test" });
  revalidatePath(`/loans/${loanRef}`);
  return r.ok ? { ok: true, note: "Compliance test ran in Vesta. Read the report there, then click I did it." } : { ok: false, error: r.error };
}

/** Switches "Always" on or off for a task, for every loan in this Vesta environment. */
export async function setAlwaysAction(templateId: string, on: boolean): Promise<DoResult> {
  const me = await who();
  if (!me) return { ok: false, error: "Your session ended. Sign in again." };
  if (!(NA_APPROVERS as string[]).includes(me)) return { ok: false, error: "Only Mark or Lorinn can switch Always on or off." };
  if (!canAlways(templateId)) return { ok: false, error: "Always isn't allowed on this task." };
  const env = await currentVestaEnv();
  if (env === "prod" && me !== "Mark") return { ok: false, error: "Only Mark can switch Always on for PROD." };
  if (on) {
    const blocked = autoBlocker(templateId, await loadBotSettings(), env);
    if (blocked) return { ok: false, error: blocked };
  }
  const err = await setAuto(env, templateId, on, me);
  revalidatePath("/loans", "layout");
  return err ? { ok: false, error: err } : { ok: true, note: on ? "On. The bot does this on every loan when it's ready, at the next hourly check." : "Off. A person does this from now on." };
}

const vestaRef = (loanRef: string) => (/^v-[0-9a-f-]{36}$/i.test(loanRef) ? loanRef.slice(2).toLowerCase() : null);
const GUID = /^[0-9a-f-]{36}$/i;

/** Posts a note on the Vesta loan (optionally on one condition) under the person's name. Returns the note id. */
async function postNote(person: string, loanRef: string, message: string, opts: { conditionId?: string | null; taskId?: string | null; templateId?: string } = {}): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const vestaId = vestaRef(loanRef);
  if (!vestaId) return { ok: false, error: "This isn't a Vesta loan." };
  const env = await currentVestaEnv();
  const body: Record<string, string> = { message: `${message.trim()}\n(${person}, HLA admin)` };
  if (opts.conditionId && GUID.test(opts.conditionId)) body.objectiveConditionId = opts.conditionId;
  if (opts.taskId && GUID.test(opts.taskId)) body.objectiveTaskId = opts.taskId;
  const r = await vestaAsPerson({ person, env, loanRef, templateId: opts.templateId, method: "POST", path: `/loans/${encodeURIComponent(vestaId)}/notes`, body, what: "add a note" });
  if (!r.ok) return { ok: false, error: r.error };
  return { ok: true, id: typeof r.data === "string" ? r.data : "" };
}

/** A note on the Vesta loan or one of its conditions, from the Conditions tab. */
export async function addVestaNoteAction(loanRef: string, text: string, conditionId: string | null, taskId: string | null): Promise<DoResult> {
  const me = await who();
  if (!me) return { ok: false, error: "Your session ended. Sign in again." };
  if (!text.trim()) return { ok: false, error: "Write the note first." };
  if (text.length > 4000) return { ok: false, error: "Keep the note under 4,000 characters." };
  const r = await postNote(me, loanRef, text, { conditionId, taskId });
  revalidatePath(`/loans/${loanRef}`);
  return r.ok ? { ok: true, note: "Saved to Vesta." } : { ok: false, error: r.error };
}

/**
 * "Done" on a task that is a check rather than a Vesta action: the note goes on the Vesta loan
 * first, and the task closes only if Vesta saved it (Mark, 2026-12-16).
 */
export async function doneWithNoteAction(loanRef: string, templateId: string, what: string): Promise<DoResult> {
  const me = await who();
  if (!me) return { ok: false, error: "Your session ended. Sign in again." };
  const t = TEMPLATE_BY_ID.get(templateId);
  if (!t) return { ok: false, error: "Unknown task." };
  if (!what.trim()) return { ok: false, error: "Say what you did or checked. It goes on the Vesta loan." };
  const checklist = await checklistOf(loanRef);
  const x = checklist.byId.get(templateId);
  if (!x) return { ok: false, error: "This task isn't on this loan's checklist." };
  const blocker = completionBlocker(x);
  if (blocker) return { ok: false, error: blocker };
  // When the person finishing it is also the one who signs off (Mark as MLO on SU-03), Done signs off too.
  const signAs = x.needsSignoff && !x.signedOff ? signRoleFor(me, t, x.row.signoffs) : null;
  const note = await postNote(me, loanRef, `Done: ${t.task}\n${what.trim()}${signAs ? `\nSigned off as ${ROLE_LABEL[signAs] ?? signAs}.` : ""}`, { templateId });
  if (!note.ok) return { ok: false, error: `Vesta didn't save the note, so the task stays open: ${note.error}` };
  const evidence = `Vesta note${note.id ? ` ${note.id.slice(0, 8)}` : ""}: ${what.trim()}`.slice(0, 500);
  const at = new Date().toISOString();
  const signoffs = signAs ? [...x.row.signoffs, { by: me, role: signAs, at, name: null, note: "Signed off with Done" }] : null;
  const err = await recordTask(
    loanRef,
    templateId,
    { manual_status: "done", completed_at: at, completed_by: me, completed_by_kind: "person", completed_via: "vesta_api", acting_vesta_user: null, evidence_ref: evidence, reopened_reason: null, ...(signoffs ? { human_signoffs: signoffs, human_signoff_by: me, human_signoff_at: at } : {}) } as never,
    { kind: "status", actor: me, detail: { to: "done", evidence, done_by: "person", via: "vesta_api", vesta_note: note.id, ...(signAs ? { signed_off_as: signAs } : {}) } },
  );
  if (!err && signAs) await recordTaskEvent(loanRef, templateId, { kind: "signoff", actor: me, detail: { role: signAs, name: null, note: "Signed off with Done" } });
  revalidatePath(`/loans/${loanRef}`);
  if (err) return { ok: false, error: `The note is on the Vesta loan, but the task couldn't be closed here: ${err}` };
  const left = signoffRule(t).needed - (x.row.signoffs.length + (signAs ? 1 : 0));
  if (x.needsSignoff && !x.signedOff && left > 0) return { ok: true, note: `Note saved in Vesta. Now waiting on sign-off from ${signerNames(t)}.` };
  return { ok: true, note: signAs ? `Note saved in Vesta, signed off as ${ROLE_LABEL[signAs] ?? signAs}, and the task is done.` : "Note saved in Vesta and the task is done." };
}

/** "Not needed for this product" (e.g. AUS on a product without one): a note on the Vesta loan, then the task is not applicable. */
export async function skipWithNoteAction(loanRef: string, templateId: string, why: string): Promise<DoResult> {
  const me = await who();
  if (!me) return { ok: false, error: "Your session ended. Sign in again." };
  const a = TASK_ACTIONS[templateId];
  const t = TEMPLATE_BY_ID.get(templateId);
  if (!a?.canSkip || !t) return { ok: false, error: "This task can't be skipped from here." };
  const reason = why.trim() || a.canSkip;
  const note = await postNote(me, loanRef, `Not needed: ${t.task}\n${reason}`, { templateId });
  if (!note.ok) return { ok: false, error: `Vesta didn't save the note, so the task stays open: ${note.error}` };
  const err = await recordTask(
    loanRef,
    templateId,
    { manual_status: "not_applicable", na_reason: reason.slice(0, 300), na_by: me, reopened_reason: null },
    { kind: "status", actor: me, detail: { to: "not_applicable", note: reason, vesta_note: note.id } },
  );
  revalidatePath(`/loans/${loanRef}`);
  return err ? { ok: false, error: `The note is on the Vesta loan, but the task couldn't be closed here: ${err}` } : { ok: true, note: "Noted in Vesta. The task is marked not needed." };
}

// ---------- Companies on the loan (title, escrow, closing agent, insurance) ----------

export type ContactOption = { id: string; company: string; person: string; type: string; place: string };
export type ContactList = { ok: true; options: ContactOption[]; onLoan: { company: string; person: string; type: string }[] } | { ok: false; error: string };

type Rec = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const fullName = (c: Rec) => str(c.fullName) || [str(c.firstName), str(c.lastName)].filter(Boolean).join(" ");

/** The companies in Vesta's contact list that fit a task, plus who is already on the loan for it. */
export async function listContactsAction(loanRef: string, templateId: string): Promise<ContactList> {
  if (!(await who())) return { ok: false, error: "Your session ended. Sign in again." };
  const spec = TASK_ACTIONS[templateId]?.contact;
  const vestaId = vestaRef(loanRef);
  if (!spec || !vestaId) return { ok: false, error: "This task doesn't add a company to the loan." };
  const env = await currentVestaEnv();
  try {
    const [all, mine] = await Promise.all([getJson("/admin-config/file-contacts", env), getJson(`/loans/${encodeURIComponent(vestaId)}/file-contacts`, env)]);
    const options = (Array.isArray(all) ? (all as Rec[]) : [])
      .filter((c) => spec.from.includes(str(c.fileContactType)) && str(c.status) !== "Rejected" && str(c.id))
      .map((c) => {
        const a = (c.address ?? {}) as Rec;
        return { id: str(c.id), company: str(c.companyName) || fullName(c), person: fullName(c), type: str(c.fileContactType), place: [str(a.city), str(a.stateCode)].filter(Boolean).join(", ") };
      })
      .sort((x, y) => x.company.localeCompare(y.company) || x.person.localeCompare(y.person));
    const onLoan = (Array.isArray(mine) ? (mine as Rec[]) : [])
      .filter((c) => str(c.fileContactType) === spec.type)
      .map((c) => ({ company: str(c.companyName), person: fullName(c), type: str(c.fileContactType) }));
    return { ok: true, options, onLoan };
  } catch (e) {
    return { ok: false, error: `Couldn't read Vesta's contact list: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** Adds a company from Vesta's contact list to the loan as the task's contact type (primary). */
export async function addContactAction(loanRef: string, templateId: string, globalId: string): Promise<DoResult> {
  const me = await who();
  if (!me) return { ok: false, error: "Your session ended. Sign in again." };
  const spec = TASK_ACTIONS[templateId]?.contact;
  const vestaId = vestaRef(loanRef);
  if (!spec || !vestaId) return { ok: false, error: "This task doesn't add a company to the loan." };
  if (!GUID.test(globalId)) return { ok: false, error: "Pick a company first." };
  const env = await currentVestaEnv();
  const r = await vestaAsPerson({
    person: me,
    env,
    loanRef,
    templateId,
    method: "POST",
    path: `/loans/${encodeURIComponent(vestaId)}/file-contacts/from-global`,
    body: { globalFileContactId: globalId, type: spec.type, isPrimary: true },
    what: `add the ${spec.label} to the loan`,
  });
  revalidatePath(`/loans/${loanRef}`);
  if (!r.ok) return { ok: false, error: r.status === 409 ? `That company is already on the loan as the ${spec.label}.` : r.error };
  return { ok: true, note: `Added to the Vesta loan as the ${spec.label}. When the order is placed, click Done and say what you ordered.` };
}

// ---------- Disclosures through DocMagic ----------

export type DisclosureStart = { ok: true; note: string; jobId: string } | { ok: false; error: string };
const PROVIDER = "DocMagic";

function disclosurePackage(templateId: string, packageType: string): string | null {
  const a = TASK_ACTIONS[templateId];
  return a?.kind === "disclosure" && a.packages?.includes(packageType) ? packageType : null;
}

/** Builds the package in DocMagic for a person to check. Nothing goes to the borrower. */
export async function previewDisclosureAction(loanRef: string, templateId: string, packageType: string): Promise<DisclosureStart> {
  const me = await who();
  if (!me) return { ok: false, error: "Your session ended. Sign in again." };
  const vestaId = vestaRef(loanRef);
  const pkg = disclosurePackage(templateId, packageType);
  if (!vestaId || !pkg) return { ok: false, error: "Pick a disclosure package." };
  const r = await vestaAsPerson({ person: me, env: await currentVestaEnv(), loanRef, templateId, method: "POST", path: `/loans/${encodeURIComponent(vestaId)}/disclosures/preview`, body: { packageType: pkg, provider: PROVIDER, bundlingOption: "Merged" }, what: `preview ${pkg} disclosures` });
  if (!r.ok) return { ok: false, error: r.error };
  const jobId = typeof r.data === "string" ? r.data : "";
  return jobId ? { ok: true, note: `DocMagic is building the ${pkg} package.`, jobId } : { ok: false, error: "Vesta took the request but returned no job to follow." };
}

/** Sends the package to the borrower through DocMagic. Reaches the borrower, so only on a person's click. */
export async function sendDisclosureAction(loanRef: string, templateId: string, packageType: string, previewJobId: string | null): Promise<DisclosureStart> {
  const me = await who();
  if (!me) return { ok: false, error: "Your session ended. Sign in again." };
  const vestaId = vestaRef(loanRef);
  const pkg = disclosurePackage(templateId, packageType);
  if (!vestaId || !pkg) return { ok: false, error: "Pick a disclosure package." };
  const body: Record<string, string> = { packageType: pkg, provider: PROVIDER };
  if (previewJobId && GUID.test(previewJobId)) body.previewRequestId = previewJobId;
  const r = await vestaAsPerson({ person: me, env: await currentVestaEnv(), loanRef, templateId, method: "POST", path: `/loans/${encodeURIComponent(vestaId)}/disclosures/send`, body, what: `send ${pkg} disclosures to the borrower` });
  if (!r.ok) return { ok: false, error: r.error };
  const jobId = typeof r.data === "string" ? r.data : "";
  return jobId ? { ok: true, note: `Sending the ${pkg} package through DocMagic.`, jobId } : { ok: false, error: "Vesta took the request but returned no job to follow. Check Disclosures in Vesta." };
}

// ---------- "Write it": a bot drafts the Vesta note ----------

export type DraftResult = { ok: true; text: string; by: "grok" | "template"; why?: string } | { ok: false; error: string };

/** Loan basics and the companies on the loan, for the note drafter. */
async function noteBasics(vestaId: string): Promise<Partial<NoteFacts>> {
  const env = await currentVestaEnv();
  const [loan, contacts] = await Promise.all([
    getJson(`/loans/${encodeURIComponent(vestaId)}`, env).catch(() => null) as Promise<Rec | null>,
    getJson(`/loans/${encodeURIComponent(vestaId)}/file-contacts`, env).catch(() => []) as Promise<unknown>,
  ]);
  const b = (Array.isArray(loan?.borrowers) ? (loan!.borrowers as Rec[]) : [])[0];
  const addr = ((loan?.subjectProperty as Rec | undefined)?.address ?? {}) as Rec;
  return {
    loanNumber: str(loan?.loanNumber) || null,
    borrower: b ? fullName(b) : null,
    property: [str(addr.line), str(addr.city), str(addr.stateCode)].filter(Boolean).join(", ") || null,
    purpose: str(loan?.loanPurpose) || null,
    stage: str(loan?.currentLoanStage) || null,
    contacts: (Array.isArray(contacts) ? (contacts as Rec[]) : []).slice(0, 12).map((c) => `${str(c.fileContactType).replace(/([a-z])([A-Z])/g, "$1 $2")}: ${str(c.companyName) || fullName(c)}${str(c.companyName) && fullName(c) ? ` (${fullName(c)})` : ""}`),
  };
}

/**
 * Drafts the note for a task (templateId) or a condition (conditionName and its instructions).
 * Only on a person's click; the draft comes back to the box for them to edit before saving.
 */
export async function draftNoteAction(loanRef: string, about: { templateId?: string; conditionName?: string; instructions?: string; docs?: string[] }, hint: string): Promise<DraftResult> {
  if (!(await who())) return { ok: false, error: "Your session ended. Sign in again." };
  const vestaId = vestaRef(loanRef);
  if (!vestaId) return { ok: false, error: "This isn't a Vesta loan." };
  const t = about.templateId ? TEMPLATE_BY_ID.get(about.templateId) : null;
  const subject = t?.task ?? about.conditionName?.slice(0, 200) ?? "";
  if (!subject) return { ok: false, error: "Nothing to write about." };
  const facts: NoteFacts = {
    ...(await noteBasics(vestaId)),
    subject,
    doneMeans: t?.output ?? about.instructions?.slice(0, 600) ?? null,
    hint: hint.slice(0, 1500),
    extra: about.docs?.length ? [`Documents: ${about.docs.slice(0, 8).join(", ")}`] : [],
  };
  const d = await draftNote(facts);
  return { ok: true, text: d.text, by: d.by, why: d.why };
}

// ---------- Delivery tasks: check Vesta, or record a delivery made outside Vesta ----------

/** "Check Vesta" when the task's bot isn't set up: the person's click reads the loan and writes the note. */
async function checkDeliveryAsPerson(me: string, loanRef: string, templateId: string, checklist: Awaited<ReturnType<typeof checklistOf>>): Promise<DoResult> {
  const a = TASK_ACTIONS[templateId];
  const t = TEMPLATE_BY_ID.get(templateId);
  const x = checklist.byId.get(templateId);
  if (!a?.delivery || !t || !x) return { ok: false, error: "This task isn't on this loan's checklist." };
  const vestaId = vestaRef(loanRef)!;
  const vLoan = await getJson(`/loans/${encodeURIComponent(vestaId)}`, await currentVestaEnv()).catch(() => null);
  const found = findDelivery(vLoan, a.delivery.types);
  if (!found.found) return { ok: false, error: `${found.why} ${notSentHint(templateId)}` };
  const blocker = completionBlocker(x);
  if (blocker) return { ok: false, error: `Vesta shows it went out, but ${blocker.charAt(0).toLowerCase()}${blocker.slice(1)}` };
  const text = deliveryNote(a.delivery.label, found);
  const note = await postNote(me, loanRef, `Done: ${t.task}\n${text}`, { templateId });
  if (!note.ok) return { ok: false, error: `Vesta didn't save the note, so the task stays open: ${note.error}` };
  const err = await recordTask(
    loanRef,
    templateId,
    { manual_status: "done", completed_at: new Date().toISOString(), completed_by: me, completed_by_kind: "person", completed_via: "vesta_api", acting_vesta_user: null, evidence_ref: text.slice(0, 500), reopened_reason: null },
    { kind: "status", actor: me, detail: { to: "done", evidence: text, done_by: "person", via: "vesta_api", vesta_note: note.id, delivery: found.deliveryId } },
  );
  revalidatePath(`/loans/${loanRef}`);
  return err ? { ok: false, error: `The note is on the Vesta loan, but the task couldn't be closed here: ${err}` } : { ok: true, note: `${text} Noted in Vesta and the task is done.` };
}

/** What to do when Vesta has no delivery yet. */
function notSentHint(templateId: string): string {
  if (["DS-04", "DS-05", "DS-06", "DS-07", "DS-09", "DS-10"].includes(templateId)) return "It goes out in the initial disclosure package: send that from DS-03, then check again. Sent another way? Record it below.";
  if (templateId === "CT-08") return "Send the Closing Disclosure from Vesta Disclosures, then check again.";
  return "Send it from Vesta, then check again. Sent another way? Record it below.";
}

export type OutsideMethod = "Mail" | "InPerson" | "Electronic";

/** Records a delivery made outside Vesta (mailed, handed over, emailed) on the Vesta loan, then closes the task. */
export async function recordOutsideDeliveryAction(loanRef: string, templateId: string, date: string, method: OutsideMethod, received: boolean): Promise<DoResult> {
  const me = await who();
  if (!me) return { ok: false, error: "Your session ended. Sign in again." };
  const a = TASK_ACTIONS[templateId];
  const t = TEMPLATE_BY_ID.get(templateId);
  const vestaId = vestaRef(loanRef);
  if (!a?.delivery || !t || !vestaId) return { ok: false, error: "This task doesn't record deliveries." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > new Date().toISOString().slice(0, 10)) return { ok: false, error: "Pick the date it went out (today or earlier)." };
  if (!["Mail", "InPerson", "Electronic"].includes(method)) return { ok: false, error: "Pick how it went out." };
  const checklist = await checklistOf(loanRef);
  const x = checklist.byId.get(templateId);
  if (!x) return { ok: false, error: "This task isn't on this loan's checklist." };
  const blocker = completionBlocker(x);
  if (blocker) return { ok: false, error: blocker };
  const env = await currentVestaEnv();
  const vLoan = (await getJson(`/loans/${encodeURIComponent(vestaId)}`, env).catch(() => null)) as Rec | null;
  const borrowerIds = (Array.isArray(vLoan?.borrowers) ? (vLoan!.borrowers as Rec[]) : []).map((b) => str(b.id)).filter((id) => GUID.test(id));
  const type = a.delivery.types[0];
  const r = await vestaAsPerson({ person: me, env, loanRef, templateId, method: "POST", path: `/loans/${encodeURIComponent(vestaId)}/disclosures/external-deliveries`, body: externalDeliveryBody(type, date, borrowerIds, received), what: `record ${a.delivery.label} delivered outside Vesta` });
  if (!r.ok) return { ok: false, error: `Vesta didn't record the delivery: ${r.error}` };
  const how = method === "Mail" ? "by mail" : method === "InPerson" ? "in person" : "electronically, outside Vesta";
  const text = `${a.delivery.label} delivered ${how} on ${date}${received ? ", received by the borrower" : ""}. Recorded as a delivery in Vesta.`;
  const note = await postNote(me, loanRef, `Done: ${t.task}\n${text}`, { templateId });
  const err = await recordTask(
    loanRef,
    templateId,
    { manual_status: "done", completed_at: new Date().toISOString(), completed_by: me, completed_by_kind: "person", completed_via: "vesta_api", acting_vesta_user: null, evidence_ref: text.slice(0, 500), reopened_reason: null },
    { kind: "status", actor: me, detail: { to: "done", evidence: text, done_by: "person", via: "vesta_api", vesta_note: note.ok ? note.id : null } },
  );
  revalidatePath(`/loans/${loanRef}`);
  if (err) return { ok: false, error: `Vesta has the delivery, but the task couldn't be closed here: ${err}` };
  return { ok: true, note: method === "Mail" ? `${text} Mailed, so Vesta counts it received 3 business days later.` : text };
}

// ---------- "Ask the bot": the task's bot reads the Vesta loan and says what's done or missing ----------

export type BotCheckResult = { ok: true; check: BotCheck } | { ok: false; error: string };

/** Only on a person's click (Grok is never called on page load). Changes nothing: the person saves the note with Done. */
export async function botCheckAction(loanRef: string, templateId: string): Promise<BotCheckResult> {
  if (!(await who())) return { ok: false, error: "Your session ended. Sign in again." };
  const vestaId = vestaRef(loanRef);
  const t = TEMPLATE_BY_ID.get(templateId);
  if (!vestaId || !t) return { ok: false, error: "This isn't a Vesta loan task." };
  const env = await currentVestaEnv();
  const id = encodeURIComponent(vestaId);
  const [loan, documents, notes, conditions, contacts, disclosures] = await Promise.all(
    [`/loans/${id}`, `/loans/${id}/documents`, `/loans/${id}/notes`, `/loans/${id}/objective-conditions`, `/loans/${id}/file-contacts`, `/loans/${id}/disclosures`].map((p) => getJson(p, env).catch(() => null)),
  );
  if (!loan) return { ok: false, error: "The Vesta loan couldn't be read." };
  return { ok: true, check: await botCheck(t, { loan, documents, notes, conditions, contacts, disclosures }) };
}

/** The role this person can sign off as on this task (not outside roles, which need the outside signer's name), or null. */
function signRoleFor(person: string, t: TaskTemplate, signoffs: { by: string }[]): string | null {
  if (signoffs.some((s) => s.by === person)) return null;
  return signoffRoles(t).find((r) => !OUTSIDE_ROLES.has(r) && (ROLE_PEOPLE[r] as string[] | undefined)?.includes(person)) ?? null;
}

const signerNames = (t: TaskTemplate) => signoffRoles(t).map((r) => `${ROLE_LABEL[r] ?? r}${ROLE_PEOPLE[r]?.length ? ` (${ROLE_PEOPLE[r].join(" or ")})` : ""}`).join(" or ");
