/**
 * Bot plans: propose, approve, then do.
 *
 * Before a bot changes anything in Vesta it writes a plan in plain words: each Vesta call it will
 * make, with the values, and the Vesta user it will act as (x-userId). A person reads it and
 * clicks OK; only then does the bot run it, through lib/tasks/bot-vesta.ts. The approved plan is
 * kept next to what each step actually did, with who approved it and when.
 *
 * Approving a plan is not a sign-off. A task that needs a person's sign-off still waits for it
 * after the bot has done the work.
 */

import { getSupabaseAdmin } from "../supabase/admin";
import type { VestaEnv } from "../vesta/config";
import { vestaAsBot, botCallBlocker, vestaUserFor } from "./bot-vesta";
import { completionBlocker, type Checklist, type ComputedTask } from "./engine";
import { BOT_BY_ID, TEMPLATE_BY_ID } from "./map";
import { NA_APPROVERS, ROLE_PEOPLE } from "./people";
import { recordBotDone, tasksDb, type BotSettings } from "./store";
import { STAGE_TEMPLATE, stageMoveBot } from "./stage-move";
import { TASK_ACTIONS, canAlways } from "./task-kinds";

export type PlanStep = { method: "GET" | "POST" | "PUT" | "PATCH"; path: string; body?: unknown; why: string };
export type Proposal = { summary: string; steps: PlanStep[]; completesTask: boolean };
export type StepResult = { step: number; method: string; path: string; ok: boolean; status: number | null; error?: string; data?: string };

export type BotPlan = {
  id: string;
  loan_ref: string;
  vesta_env: VestaEnv;
  template_id: string;
  bot: string;
  acting_vesta_user: string | null;
  acting_vesta_user_name: string | null;
  summary: string;
  steps: PlanStep[];
  completes_task: boolean;
  status: "proposed" | "running" | "done" | "failed" | "rejected" | "expired";
  proposed_by: string;
  proposed_at: string;
  decided_by: string | null;
  decided_at: string | null;
  reject_reason: string | null;
  results: StepResult[] | null;
  finished_at: string | null;
};

/** A plan not approved within a day is stale: the loan may have moved on. */
export const PLAN_TTL_MS = 24 * 3600_000;

// ── what each bot can plan ──

const compliance = (label: string): ((x: ComputedTask, vestaId: string) => Proposal | null) => (x, vestaId) =>
  x.status !== "ready"
    ? null
    : {
        summary: `Run Vesta's ${label} on this loan, then read the latest compliance report so a person can review the result. This doesn't mark ${x.t.id} done: a person does that after reading the report.`,
        steps: [
          { method: "PUT", path: `/loans/${vestaId}/compliance/run`, why: `Runs the ${label}.` },
          { method: "GET", path: `/loans/${vestaId}/compliance-reports/latest`, why: "Reads the result for the reviewer." },
        ],
        completesTask: false,
      };

/** Tasks a bot can plan today, by task id. More are added one bot at a time. */
export const PROPOSERS: Record<string, (x: ComputedTask, vestaId: string) => Proposal | null> = {
  "DS-02": compliance("pre-disclosure compliance test (APR, QM points and fees, HOEPA, HPML, state tests)"),
  "CT-03": compliance("final compliance test (APR, points and fees, tolerances, state high-cost)"),
};

/** Whether this bot may write plans: switched on, set to act after a person's OK, with a Vesta user for this environment. */
export const botPlans = (b: BotSettings | undefined, env: VestaEnv) => Boolean(b?.enabled && (b.autonomy === "act_with_review" || b.autonomy === "act") && vestaUserFor(b, env));

const missingTable = (e: { code?: string; message?: string } | null) => Boolean(e && (e.code === "42P01" || e.code === "PGRST205" || /bot_plans/.test(e.message ?? "")));

/** Writes a plan for every ready task its bot can plan, at most one open plan per task. */
export async function proposePlans(loanRef: string, env: VestaEnv, checklist: Checklist, bots: Map<string, BotSettings>, by = "sweep"): Promise<number> {
  const vestaId = encodeURIComponent(loanRef.replace(/^v-/, ""));
  const rows = checklist.tasks.flatMap((x) => {
    const p = PROPOSERS[x.t.id];
    const b = bots.get(x.t.owner_bot);
    if (!p || !botPlans(b, env) || completionBlocker(x)) return [];
    const plan = p(x, vestaId);
    return plan ? [planRow(loanRef, env, x.t.id, b!, plan, by)] : [];
  });
  let made = 0;
  for (const r of rows) {
    const res = await getSupabaseAdmin().from("bot_plans").insert(r);
    if (!res.error) made++;
    else if (missingTable(res.error)) return made;
  }
  return made;
}

function planRow(loanRef: string, env: VestaEnv, templateId: string, b: BotSettings, plan: Proposal, by: string) {
  const user = vestaUserFor(b, env)!;
  const name = user.name;
  return {
    loan_ref: loanRef,
    vesta_env: env,
    template_id: templateId,
    bot: b.id,
    acting_vesta_user: user.id,
    acting_vesta_user_name: name,
    summary: `${BOT_BY_ID.get(b.id)?.name ?? b.id} bot, acting as ${env.toUpperCase()} Vesta user ${name ? `${name} (${user.id})` : user.id}: ${plan.summary}`,
    steps: plan.steps,
    completes_task: plan.completesTask,
    proposed_by: by === "sweep" ? `bot:${b.id}` : by,
  };
}

/** One plan for one task, when a person asks for it from the loan page. */
export async function proposeOne(loanRef: string, env: VestaEnv, x: ComputedTask, b: BotSettings | undefined, by: string): Promise<string | null> {
  const p = PROPOSERS[x.t.id];
  if (!p) return "This bot can't plan this task yet.";
  if (!botPlans(b, env)) return `Switch the bot on, set it to act after a person's OK, and give it a ${env.toUpperCase()} Vesta user first (Settings, Bots).`;
  const blocker = completionBlocker(x);
  if (blocker) return blocker;
  const plan = p(x, encodeURIComponent(loanRef.replace(/^v-/, "")));
  if (!plan) return "There's nothing for the bot to do on this task right now.";
  const r = await getSupabaseAdmin().from("bot_plans").insert(planRow(loanRef, env, x.t.id, b!, plan, by));
  if (r.error) return r.error.code === "23505" ? "This task already has a plan waiting." : missingTable(r.error) ? "Run the Supabase migration 20261130020000_task_completion.sql first." : r.error.message;
  return null;
}

/**
 * A plan to move the loan to another Vesta stage, when a person asks for it from the loan page.
 * The bot that owns the target stage writes it; a person OKs it in Inbox, Bot plans.
 */
export async function proposeStageMove(loanRef: string, env: VestaEnv, from: string | null, to: string, bots: Map<string, BotSettings>, by: string): Promise<string | null> {
  const botId = stageMoveBot(to);
  if (!botId) return "A bot can't move a loan to that stage. Do it in Vesta.";
  const b = bots.get(botId);
  const name = BOT_BY_ID.get(botId)?.name ?? botId;
  if (!botPlans(b, env)) return `Switch on the ${name} bot, set it to act after a person's OK, and give it a ${env.toUpperCase()} Vesta user first (Settings, Bots).`;
  const vestaId = encodeURIComponent(loanRef.replace(/^v-/, ""));
  const plan: Proposal = {
    summary: `Move the loan in Vesta from ${from ?? "its current stage"} to ${to}. This changes the stage only; tasks are still marked done on the loan page.`,
    steps: [{ method: "PUT", path: `/loans/${vestaId}/loan-stage`, body: { loanStageTemplateName: to }, why: `Sets the Vesta stage to ${to}.` }],
    completesTask: false,
  };
  const r = await getSupabaseAdmin().from("bot_plans").insert(planRow(loanRef, env, STAGE_TEMPLATE, b!, plan, by));
  if (r.error) return r.error.code === "23505" ? "This loan already has a stage move waiting in Inbox, Bot plans." : missingTable(r.error) ? "Run the Supabase migration 20261130020000_task_completion.sql first." : r.error.message;
  return null;
}

export async function loadPlans(opts: { open?: boolean; loanRef?: string; limit?: number } = {}): Promise<{ available: boolean; plans: BotPlan[] }> {
  const db = await tasksDb();
  if (!db.ok) return { available: false, plans: [] };
  let q = getSupabaseAdmin().from("bot_plans").select("*").order("proposed_at", { ascending: false }).limit(opts.limit ?? 50);
  if (opts.open) q = q.eq("status", "proposed");
  else if (opts.open === false) q = q.neq("status", "proposed");
  if (opts.loanRef) q = q.eq("loan_ref", opts.loanRef);
  const r = await q;
  if (r.error) return { available: !missingTable(r.error), plans: [] };
  return { available: true, plans: (r.data ?? []) as BotPlan[] };
}

/** Who may OK a bot's plan: Mark or Lorinn, or a person in the task's human role. PROD plans: Mark only. */
export function canApprove(person: string, plan: Pick<BotPlan, "template_id" | "vesta_env">): boolean {
  if (plan.vesta_env === "prod") return person === "Mark";
  if ((NA_APPROVERS as string[]).includes(person)) return true;
  if (plan.template_id === STAGE_TEMPLATE) return (ROLE_PEOPLE.processor as string[]).includes(person);
  const role = TEMPLATE_BY_ID.get(plan.template_id)?.human_role;
  return Boolean(role && (ROLE_PEOPLE[role] as string[] | undefined)?.includes(person));
}

const log = (plan: BotPlan, actor: string, detail: Record<string, unknown>) =>
  getSupabaseAdmin()
    .from("loan_task_events")
    .insert({ loan_ref: plan.loan_ref, template_id: plan.template_id, kind: "plan", actor, detail: { plan: plan.id, bot: plan.bot, acting_as_vesta_user: plan.acting_vesta_user, acting_as_name: plan.acting_vesta_user_name, ...detail } })
    .then(() => undefined, () => undefined);

export async function rejectPlan(id: string, person: string, reason: string): Promise<string | null> {
  const r = await getSupabaseAdmin().from("bot_plans").update({ status: "rejected", decided_by: person, decided_at: new Date().toISOString(), reject_reason: reason || null }).eq("id", id).eq("status", "proposed").select("*");
  if (r.error) return r.error.message;
  if (!r.data?.length) return "This plan was already decided.";
  await log(r.data[0] as BotPlan, person, { decision: "rejected", reason: reason || null });
  return null;
}

/**
 * A person OKs the plan and the bot runs it, step by step, as the plan's Vesta user. Stops at
 * the first failed step. The task is marked done (by the bot) only when the plan says it
 * finishes the task and every step worked; sign-offs are still needed where the task needs one.
 */
export async function approveAndRun(args: { id: string; person: string; checklist: (loanRef: string) => Promise<Checklist>; bots: Map<string, BotSettings>; always?: boolean; doIt?: boolean }): Promise<{ ok: boolean; message: string }> {
  const s = getSupabaseAdmin();
  const got = await s.from("bot_plans").select("*").eq("id", args.id).maybeSingle();
  if (got.error || !got.data) return { ok: false, message: got.error?.message ?? "Plan not found." };
  const plan = got.data as BotPlan;
  if (plan.status !== "proposed") return { ok: false, message: "This plan was already decided." };
  // A person's "Do it" click on the loan page is the OK for that task (Mark, 2026-12-16). "Always",
  // switched on by Mark or Lorinn for internal work only, stands in for the click.
  const byAlways = Boolean(args.always && canAlways(plan.template_id));
  const byClick = Boolean(args.doIt && TASK_ACTIONS[plan.template_id] && (plan.vesta_env !== "prod" || args.person === "Mark"));
  if (!byAlways && !byClick && !canApprove(args.person, plan)) return { ok: false, message: plan.vesta_env === "prod" ? "Only Mark can OK a plan on PROD." : "You can't OK this bot's plan." };
  const now = () => new Date().toISOString();
  if (Date.now() - new Date(plan.proposed_at).getTime() > PLAN_TTL_MS) {
    await s.from("bot_plans").update({ status: "expired", finished_at: now() }).eq("id", plan.id).eq("status", "proposed");
    return { ok: false, message: "This plan is more than a day old, so it expired. The bot will write a fresh one." };
  }
  // The loan may have moved since the plan was written.
  const stageMove = plan.template_id === STAGE_TEMPLATE;
  const x = stageMove ? null : (await args.checklist(plan.loan_ref)).byId.get(plan.template_id);
  const stale = stageMove ? null : !x ? "This task isn't on the loan's checklist any more." : ["done", "waived", "not_applicable"].includes(x.status) ? "This task is already closed." : completionBlocker(x);
  const bot = args.bots.get(plan.bot);
  const changed = vestaUserFor(bot, plan.vesta_env)?.id !== plan.acting_vesta_user ? "The bot's Vesta user changed since this plan was written." : null;
  const why = stale ?? changed ?? plan.steps.map((st) => botCallBlocker(bot, st.method, st.path, plan.vesta_env)).find(Boolean) ?? null;
  if (why) {
    await s.from("bot_plans").update({ status: "expired", decided_by: args.person, decided_at: now(), reject_reason: why, finished_at: now() }).eq("id", plan.id).eq("status", "proposed");
    return { ok: false, message: `Not run: ${why}` };
  }
  const claim = await s.from("bot_plans").update({ status: "running", decided_by: args.person, decided_at: now() }).eq("id", plan.id).eq("status", "proposed").select("id");
  if (claim.error || !claim.data?.length) return { ok: false, message: "This plan was already decided." };
  await log(plan, args.person, { decision: "approved", steps: plan.steps.length });

  const results: StepResult[] = [];
  for (const [i, st] of plan.steps.entries()) {
    const r = await vestaAsBot({ bot: bot!, loanRef: plan.loan_ref, templateId: plan.template_id, method: st.method, path: st.path, body: st.body, env: plan.vesta_env });
    results.push(r.ok ? { step: i + 1, method: st.method, path: st.path, ok: true, status: r.status, data: JSON.stringify(r.data ?? null).slice(0, 1500) } : { step: i + 1, method: st.method, path: st.path, ok: false, status: r.status, error: r.error });
    if (!r.ok) break;
  }
  const allOk = results.length === plan.steps.length && results.every((r) => r.ok);
  await s.from("bot_plans").update({ status: allOk ? "done" : "failed", results, finished_at: now() }).eq("id", plan.id);
  await log(plan, `bot:${plan.bot}`, { result: allOk ? "done" : "failed", approved_by: args.person });
  if (allOk && plan.completes_task) {
    const err = await recordBotDone(plan.loan_ref, plan.template_id, { id: plan.bot, name: BOT_BY_ID.get(plan.bot)?.name ?? plan.bot }, { id: plan.acting_vesta_user!, name: plan.acting_vesta_user_name }, `Bot plan ${plan.id.slice(0, 8)}, approved by ${args.person}`);
    if (err) return { ok: true, message: `Done in Vesta, but the task couldn't be updated: ${err}` };
  }
  if (stageMove) return allOk ? { ok: true, message: "Done. The loan moved in Vesta; reload the loan page to see it." } : { ok: false, message: `Step ${results.length} failed: ${results.at(-1)?.error ?? "unknown error"}` };
  return allOk ? { ok: true, message: plan.completes_task ? "Done. The bot finished the task." : "Done. Check the result, then mark the task done." } : { ok: false, message: `Step ${results.length} failed: ${results.at(-1)?.error ?? "unknown error"}` };
}
