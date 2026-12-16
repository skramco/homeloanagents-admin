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
import { autoBlocker, botDoTask, setAuto } from "@/lib/tasks/auto";
import { applyOverrides, emptyFacts } from "@/lib/tasks/facts";
import { buildChecklist, completionBlocker, signoffRoles } from "@/lib/tasks/engine";
import { TEMPLATE_BY_ID } from "@/lib/tasks/map";
import { recordTask } from "@/lib/tasks/store";
import { NA_APPROVERS } from "@/lib/tasks/people";
import { loadBotSettings, loadLoanTaskState, loadSettings } from "@/lib/tasks/store";
import { TASK_ACTIONS, canAlways } from "@/lib/tasks/task-kinds";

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
  if (!a || a.kind !== "compliance") return { ok: false, error: "Use the task's own panel for this one." };
  const [env, bots, checklist] = await Promise.all([currentVestaEnv(), loadBotSettings(), checklistOf(loanRef)]);
  const vestaId = loanRef.slice(2).toLowerCase();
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
  const note = await postNote(me, loanRef, `Done: ${t.task}\n${what.trim()}`, { templateId });
  if (!note.ok) return { ok: false, error: `Vesta didn't save the note, so the task stays open: ${note.error}` };
  const evidence = `Vesta note${note.id ? ` ${note.id.slice(0, 8)}` : ""}: ${what.trim()}`.slice(0, 500);
  const err = await recordTask(
    loanRef,
    templateId,
    { manual_status: "done", completed_at: new Date().toISOString(), completed_by: me, completed_by_kind: "person", completed_via: "vesta_api", acting_vesta_user: null, evidence_ref: evidence, reopened_reason: null },
    { kind: "status", actor: me, detail: { to: "done", evidence, done_by: "person", via: "vesta_api", vesta_note: note.id } },
  );
  revalidatePath(`/loans/${loanRef}`);
  if (err) return { ok: false, error: `The note is on the Vesta loan, but the task couldn't be closed here: ${err}` };
  return { ok: true, note: x.needsSignoff ? `Note saved in Vesta. It still needs sign-off from: ${signoffRoles(t).join(" or ")}.` : "Note saved in Vesta and the task is done." };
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
