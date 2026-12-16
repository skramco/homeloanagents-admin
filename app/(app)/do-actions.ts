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
import { buildChecklist } from "@/lib/tasks/engine";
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
