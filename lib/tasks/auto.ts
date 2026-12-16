/**
 * "Always": tasks a bot does on its own every time, switched on per task by Mark or Lorinn from
 * the loan page. Internal work only (see task-kinds.ts). The hourly sweep runs them.
 *
 * - Compliance runs (DS-02, CT-03): the bot writes its plan and runs it; a person still reads
 *   the report and marks the task done.
 * - Delivery tasks (Toolkit, counseling list, ECOA notice, SSPL, 4506-C, flood notice, CD...):
 *   the bot reads the loan's deliveries and, when the document went out, notes it and closes the task.
 * - AUS (SU-08): the bot submits DU and marks the task in progress with the job id; the next
 *   sweep checks the job and marks it done, or "needs a person" with Vesta's reasons.
 */

import { getSupabaseAdmin } from "../supabase/admin";
import { vestaFetch, type VestaEnv } from "../vesta/config";
import { jobText } from "../vesta/work";
import { vestaAsBot, vestaUserFor } from "./bot-vesta";
import { completionBlocker, type Checklist } from "./engine";
import { BOT_BY_ID, TEMPLATE_BY_ID } from "./map";
import { approveAndRun, botPlans, proposeOne } from "./plans";
import { recordBotDone, recordTask, tasksDb, type BotSettings } from "./store";
import { deliveryNote, findDelivery } from "./delivery";
import { AUS_JOB_PREFIX, TASK_ACTIONS, autoOn, canAlways, type AutoTasks } from "./task-kinds";

const KEY = "auto_tasks";

export async function loadAuto(): Promise<AutoTasks> {
  const db = await tasksDb();
  if (!db.ok) return {};
  const r = await getSupabaseAdmin().from("task_settings").select("value").eq("key", KEY).maybeSingle();
  return (r.data?.value ?? {}) as AutoTasks;
}

export async function setAuto(env: VestaEnv, templateId: string, on: boolean, by: string): Promise<string | null> {
  if (!canAlways(templateId)) return "Always isn't allowed on this task: it reaches the borrower or their credit, or a bot can't do all of it.";
  const db = await tasksDb();
  if (!db.ok) return db.why;
  const cur = await loadAuto();
  const list = new Set(cur[env] ?? []);
  if (on) list.add(templateId);
  else list.delete(templateId);
  const value: AutoTasks = { ...cur, [env]: [...list].sort() };
  const r = await getSupabaseAdmin().from("task_settings").upsert({ key: KEY, value, updated_by: by, updated_at: new Date().toISOString() });
  return r.error?.message ?? null;
}

/** Why the bot that owns this task can't do it on its own here, or null when it can. */
export function autoBlocker(templateId: string, bots: Map<string, BotSettings>, env: VestaEnv): string | null {
  const t = TEMPLATE_BY_ID.get(templateId);
  if (!t) return "Unknown task.";
  const b = bots.get(t.owner_bot);
  if (botPlans(b, env)) return null;
  return `The ${BOT_BY_ID.get(t.owner_bot)?.name ?? t.owner_bot} bot needs to be switched on, allowed to act, and given a ${env.toUpperCase()} Vesta user first (Settings, Bots).`;
}

/** Runs one task's bot work now. Used by "Do it" (person) and by Always (sweep). */
export async function botDoTask(args: { loanRef: string; env: VestaEnv; checklist: Checklist; bots: Map<string, BotSettings>; templateId: string; person: string; always?: boolean }): Promise<{ ok: boolean; message: string }> {
  const { loanRef, env, checklist, bots, templateId } = args;
  const a = TASK_ACTIONS[templateId];
  const x = checklist.byId.get(templateId);
  if (!a || !x) return { ok: false, message: "A bot can't do this task from here." };
  const blocker = completionBlocker(x);
  if (blocker) return { ok: false, message: blocker };
  const t = x.t;
  const b = bots.get(t.owner_bot);
  const vestaId = encodeURIComponent(loanRef.replace(/^v-/, ""));

  if (a.kind === "compliance") {
    const made = await proposeOne(loanRef, env, x, b, args.always ? `bot:${t.owner_bot}` : args.person);
    if (made && !/already has a plan/.test(made)) return { ok: false, message: made };
    const open = await getSupabaseAdmin().from("bot_plans").select("id").eq("loan_ref", loanRef).eq("template_id", templateId).eq("status", "proposed").order("proposed_at", { ascending: false }).limit(1).maybeSingle();
    if (!open.data) return { ok: false, message: open.error?.message ?? "The bot's plan wasn't saved." };
    return approveAndRun({ id: open.data.id as string, person: args.person, bots, checklist: async () => checklist, always: args.always, doIt: !args.always });
  }

  if (a.kind === "aus") {
    const r = await vestaAsBot({ bot: b!, loanRef, templateId, method: "POST", path: `/loans/${vestaId}/aus`, body: { underwritingEngine: "FannieMaeDesktopUnderwriter", submittingPartyType: "Lender" }, env });
    if (!r.ok) return { ok: false, message: r.error };
    const jobId = typeof r.data === "string" ? r.data : "";
    if (!jobId) return { ok: false, message: "Vesta took the AUS request but returned no job to follow." };
    const user = vestaUserFor(b, env);
    const err = await recordTask(
      loanRef,
      templateId,
      { manual_status: "in_progress", evidence_ref: `${AUS_JOB_PREFIX}${jobId}`, reopened_reason: null },
      { kind: "status", actor: `bot:${t.owner_bot}`, detail: { to: "in_progress", note: "DU submitted", job: jobId, always: Boolean(args.always), by: args.person, acting_as_vesta_user: user?.id, acting_as_name: user?.name } },
    );
    return err ? { ok: false, message: err } : { ok: true, message: "DU submitted. The result shows on the task when it finishes." };
  }

  if (a.kind === "delivery" && a.delivery) {
    // Read the loan's deliveries as the bot; if the document went out, note it on the loan and close the task.
    const got = await vestaAsBot({ bot: b!, loanRef, templateId, method: "GET", path: `/loans/${vestaId}`, env });
    if (!got.ok) return { ok: false, message: got.error };
    const found = findDelivery(got.data, a.delivery.types);
    if (!found.found) return { ok: false, message: `${found.why} Send it from Vesta (the initial package goes out from DS-03), then check again.` };
    const text = deliveryNote(a.delivery.label, found);
    const bot = { id: t.owner_bot, name: BOT_BY_ID.get(t.owner_bot)?.name ?? t.owner_bot };
    const by = args.always ? "Always" : args.person;
    const note = await vestaAsBot({ bot: b!, loanRef, templateId, method: "POST", path: `/loans/${vestaId}/notes`, body: { message: `Done: ${t.task}\n${text}\n(${bot.name} bot, ${args.always ? "on its own (Always)" : `asked by ${by}`}, HLA admin)` }, env });
    if (!note.ok) return { ok: false, message: `Vesta didn't save the note, so the task stays open: ${note.error}` };
    const user = vestaUserFor(b, env);
    const err = await recordBotDone(loanRef, templateId, bot, user ?? { id: "unknown", name: null }, text, { method: "POST", path: `/loans/${vestaId}/notes`, status: note.status });
    return err ? { ok: false, message: `The note is on the Vesta loan, but the task couldn't be closed here: ${err}` } : { ok: true, message: `${text} The ${bot.name} bot noted it in Vesta and closed the task.` };
  }

  return { ok: false, message: "A bot can't do this task on its own." };
}

/** Checks AUS jobs a bot started. Done → task done; failed → needs a person, with Vesta's reasons. */
export async function followBotJobs(loanRef: string, env: VestaEnv, checklist: Checklist, bots: Map<string, BotSettings>): Promise<number> {
  let n = 0;
  for (const x of checklist.tasks) {
    const ref = x.row.evidence_ref ?? "";
    if (x.status !== "in_progress" || !ref.startsWith(AUS_JOB_PREFIX)) continue;
    const jobId = ref.slice(AUS_JOB_PREFIX.length);
    const res = await vestaFetch(`/loans/${encodeURIComponent(loanRef.replace(/^v-/, ""))}/aus/${encodeURIComponent(jobId)}`, { signal: AbortSignal.timeout(10_000) }, env).catch(() => null);
    if (!res?.ok) continue;
    const out = jobText("aus", await res.json().catch(() => null));
    if (!out.done) continue;
    const b = bots.get(x.t.owner_bot);
    const user = vestaUserFor(b, env);
    if (out.ok) await recordBotDone(loanRef, x.t.id, { id: x.t.owner_bot, name: BOT_BY_ID.get(x.t.owner_bot)?.name ?? x.t.owner_bot }, user ?? { id: "unknown", name: null }, `DU finished (job ${jobId.slice(0, 8)}). Findings are in Vesta.`);
    else await recordTask(loanRef, x.t.id, { manual_status: "needs_human", evidence_ref: out.text.slice(0, 500) }, { kind: "status", actor: `bot:${x.t.owner_bot}`, detail: { to: "needs_human", note: out.text.slice(0, 300), job: jobId } });
    n++;
  }
  return n;
}

/** The sweep's part: follow running jobs, then do every ready task that has Always on. */
export async function runAlways(loanRef: string, env: VestaEnv, checklist: Checklist, bots: Map<string, BotSettings>, auto: AutoTasks): Promise<number> {
  let n = await followBotJobs(loanRef, env, checklist, bots).catch(() => 0);
  for (const x of checklist.tasks) {
    if (x.status !== "ready" || !autoOn(auto, env, x.t.id) || autoBlocker(x.t.id, bots, env)) continue;
    const r = await botDoTask({ loanRef, env, checklist, bots, templateId: x.t.id, person: "Always", always: true }).catch(() => null);
    if (r?.ok) n++;
  }
  return n;
}
