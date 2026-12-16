"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { SESSION_COOKIE, verifySessionValue } from "@/lib/session";
import { buildChecklist, CLEARED, completionBlocker, MANUAL_STATUSES, signoffRoles, type Signoff, type TaskSettings, type TaskStatus } from "@/lib/tasks/engine";
import { applyOverrides, emptyFacts, type DateKey, type FactOverrides } from "@/lib/tasks/facts";
import { BOTS, TEMPLATE_BY_ID, type LoanType } from "@/lib/tasks/map";
import { NA_APPROVERS, OUTSIDE_ROLES, ROLE_PEOPLE } from "@/lib/tasks/people";
import { isVestaUserId } from "@/lib/tasks/bot-vesta";
import { approveAndRun, proposeOne, proposeStageMove, rejectPlan, type BotPlan } from "@/lib/tasks/plans";
import { phaseOwner, VESTA_STAGES } from "@/lib/tasks/stages";
import { canRunStageTest } from "@/lib/tasks/stage-move";
import { BAR, levelOf, loadLadder, loadScores, planKey, qualifies, setLevel, stepBack, type Level } from "@/lib/autonomy";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { currentVestaEnv } from "@/lib/vesta/config";
import {
  loadBotSettings,
  loadLoanTaskState,
  loadSettings,
  recordNudges,
  recordTask,
  saveBotSettings,
  saveOverrides,
  saveSettings,
  seedTaskMap,
  type BotSettings,
} from "@/lib/tasks/store";

export type ActionResult = { ok: true; note?: string } | { ok: false; error: string };

async function who(): Promise<string | null> {
  const s = await verifySessionValue((await cookies()).get(SESSION_COOKIE)?.value);
  return s?.name ?? null;
}

/** The loan's checklist as saved (no Vesta call), for checking a request against the rules. */
async function current(loanRef: string) {
  const [state, settings] = await Promise.all([loadLoanTaskState(loanRef), loadSettings()]);
  const facts = applyOverrides(state.facts ?? emptyFacts(), state.overrides);
  return { state, checklist: buildChecklist(facts, state.rows, settings) };
}

const done = (loanRef: string, r: string | null, note?: string): ActionResult => {
  if (r) return { ok: false, error: r };
  revalidatePath(`/loans/${loanRef}`);
  return { ok: true, note };
};

export async function markTaskDone(loanRef: string, templateId: string, evidence: string, via: "vesta_ui" | "outside_vesta" = "vesta_ui"): Promise<ActionResult> {
  const me = await who();
  if (!me) return { ok: false, error: "Your session ended. Sign in again." };
  const t = TEMPLATE_BY_ID.get(templateId);
  if (!t) return { ok: false, error: "Unknown task." };
  if (via !== "vesta_ui" && via !== "outside_vesta") return { ok: false, error: "Say where the work was done." };
  const { checklist } = await current(loanRef);
  const x = checklist.byId.get(templateId);
  if (!x) return { ok: false, error: "This task isn't on this loan's checklist." };
  const blocker = completionBlocker(x);
  if (blocker) return { ok: false, error: blocker };
  if (!evidence.trim()) return { ok: false, error: `Add the evidence: ${t.output}.` };
  // Who did the work is kept apart from who signs off: marking it done isn't a sign-off.
  const r = await recordTask(
    loanRef,
    templateId,
    { manual_status: "done", completed_at: new Date().toISOString(), completed_by: me, completed_by_kind: "person", completed_via: via, acting_vesta_user: null, evidence_ref: evidence.trim(), reopened_reason: null },
    { kind: "status", actor: me, detail: { to: "done", evidence: evidence.trim(), done_by: "person", via } },
  );
  return done(loanRef, r, x.needsSignoff ? `Saved. It still needs sign-off from: ${signoffRoles(t).join(" or ")}.` : undefined);
}

export async function signOffTask(loanRef: string, templateId: string, signerName: string, note: string): Promise<ActionResult> {
  const me = await who();
  if (!me) return { ok: false, error: "Your session ended. Sign in again." };
  const t = TEMPLATE_BY_ID.get(templateId);
  if (!t || t.human_required !== "required") return { ok: false, error: "This task doesn't need a sign-off." };
  const roles = signoffRoles(t);
  const role = roles.find((r) => (ROLE_PEOPLE[r] as string[] | undefined)?.includes(me));
  if (!role) return { ok: false, error: `Only ${roles.map((r) => (ROLE_PEOPLE[r] ?? []).join(" or ")).join(" or ")} can sign off this task.` };
  if (OUTSIDE_ROLES.has(role) && !signerName.trim()) return { ok: false, error: `Name the ${role.replace(/_/g, " ")} who signed off.` };
  const { state } = await current(loanRef);
  const row = state.rows.find((r) => r.template_id === templateId);
  const signoffs = row?.signoffs ?? [];
  if (signoffs.some((s) => s.by === me)) return { ok: false, error: templateId === "FN-04" ? "The wire needs a second, different person." : "You already signed off." };
  const at = new Date().toISOString();
  const next = [...signoffs, { by: me, role, at, name: signerName.trim() || null, note: note.trim() || null }];
  const r = await recordTask(loanRef, templateId, { human_signoffs: next, human_signoff_by: me, human_signoff_at: at } as never, { kind: "signoff", actor: me, detail: { role, name: signerName.trim() || null, note: note.trim() || null } });
  return done(loanRef, r);
}

export async function setTaskStatus(loanRef: string, templateId: string, status: TaskStatus | "clear"): Promise<ActionResult> {
  const me = await who();
  if (!me) return { ok: false, error: "Your session ended. Sign in again." };
  if (status !== "clear" && !MANUAL_STATUSES.includes(status)) return { ok: false, error: "That status can't be set by hand." };
  const r = await recordTask(
    loanRef,
    templateId,
    status === "clear" ? { manual_status: null, completed_at: null, completed_by: null, waived_reason: null, waived_by: null, na_reason: null, na_by: null } : { manual_status: status },
    { kind: "status", actor: me, detail: { to: status === "clear" ? "reopened by hand" : status } },
  );
  return done(loanRef, r);
}

export async function waiveTask(loanRef: string, templateId: string, reason: string): Promise<ActionResult> {
  const me = await who();
  if (!me) return { ok: false, error: "Your session ended. Sign in again." };
  const t = TEMPLATE_BY_ID.get(templateId);
  if (!t) return { ok: false, error: "Unknown task." };
  if (t.gate_type === "regulatory" || t.hard_gate) return { ok: false, error: "Regulatory and hard-gate tasks can't be waived. Mark it not applicable with a reason instead, if it truly doesn't apply." };
  if (!reason.trim()) return { ok: false, error: "Give a reason for the waiver." };
  const r = await recordTask(loanRef, templateId, { manual_status: "waived", waived_reason: reason.trim(), waived_by: me }, { kind: "waive", actor: me, detail: { reason: reason.trim() } });
  return done(loanRef, r);
}

export async function markNotApplicable(loanRef: string, templateId: string, reason: string): Promise<ActionResult> {
  const me = await who();
  if (!me) return { ok: false, error: "Your session ended. Sign in again." };
  const t = TEMPLATE_BY_ID.get(templateId);
  if (!t) return { ok: false, error: "Unknown task." };
  if (!reason.trim()) return { ok: false, error: "Give the reason it doesn't apply." };
  if ((t.gate_type === "regulatory" || t.hard_gate) && !(NA_APPROVERS as string[]).includes(me)) {
    return { ok: false, error: `This is a ${t.hard_gate ? "hard gate" : "regulatory task"}: only ${NA_APPROVERS.join(" or ")} can approve marking it not applicable.` };
  }
  const r = await recordTask(loanRef, templateId, { manual_status: "not_applicable", na_reason: reason.trim(), na_by: me }, { kind: "not_applicable", actor: me, detail: { reason: reason.trim() } });
  return done(loanRef, r);
}

export async function logNudge(loanRef: string, templateId: string, via: string): Promise<ActionResult> {
  const me = await who();
  if (!me) return { ok: false, error: "Your session ended. Sign in again." };
  await recordNudges(loanRef, [templateId], via || "logged by hand", me);
  return done(loanRef, null);
}

const LOAN_TYPES: LoanType[] = ["purchase", "rate_term", "cash_out"];

/** Sets (or clears, with null) a loan fact by hand. Everything recomputes on the next load. */
export type FactChange = { key: string; value: string | boolean | null };

/** Applies one change to the overrides in place. Returns an error, or null. */
function applyFactChange(o: FactOverrides, key: string, value: string | boolean | null, me: string): string | null {
  if (key === "loanType") {
    if (value !== null && !LOAN_TYPES.includes(value as LoanType)) return "Unknown loan type.";
    if (value === null) delete o.loanType;
    else o.loanType = value as LoanType;
  } else if (key === "occupancy") {
    if (value !== null && !["primary", "second_home", "investment"].includes(String(value))) return "Unknown occupancy.";
    if (value === null) delete o.occupancy;
    else o.occupancy = value as FactOverrides["occupancy"];
  } else if (key === "state") {
    if (value === null) delete o.state;
    else o.state = typeof value === "string" ? value.toUpperCase().slice(0, 2) : null;
  } else if (key.startsWith("date:")) {
    if (value !== null && !/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return "Use a date like 2026-12-15.";
    o.dates![key.slice(5) as DateKey] = value as string | null;
  } else if (key.startsWith("flag:")) {
    if (value === null) delete o.flags![key.slice(5)];
    else o.flags![key.slice(5)] = value === true || value === "true";
  } else return `Unknown fact: ${key}.`;
  o.by![key] = me;
  return null;
}

/**
 * Saves any number of fact answers for a loan in one write. Every change is checked first,
 * so either all of them save or none do, and each one is logged as its own history line.
 */
export async function setLoanFacts(loanRef: string, changes: FactChange[]): Promise<ActionResult> {
  const me = await who();
  if (!me) return { ok: false, error: "Your session ended. Sign in again." };
  if (!changes.length) return { ok: false, error: "Nothing to save." };
  if (changes.length > 200) return { ok: false, error: "Too many changes at once." };
  const { state } = await current(loanRef);
  const o: FactOverrides = { ...state.overrides, dates: { ...(state.overrides.dates ?? {}) }, flags: { ...(state.overrides.flags ?? {}) }, by: { ...(state.overrides.by ?? {}) } };
  for (const c of changes) {
    const err = applyFactChange(o, c.key, c.value, me);
    if (err) return { ok: false, error: err };
  }
  const r = await saveOverrides(loanRef, o, changes.map((c) => ({ actor: me, detail: { key: c.key, value: c.value, ...(changes.length > 1 ? { batch: changes.length } : {}) } })));
  return done(loanRef, r, changes.length > 1 ? `Saved ${changes.length} answers.` : undefined);
}

export async function setLoanFact(loanRef: string, key: string, value: string | boolean | null): Promise<ActionResult> {
  return setLoanFacts(loanRef, [{ key, value }]);
}

// ── admin: task map, bots, settings ──

export async function seedTaskMapAction(): Promise<ActionResult> {
  const me = await who();
  if (!me) return { ok: false, error: "Your session ended. Sign in again." };
  const r = await seedTaskMap(me);
  revalidatePath("/settings/tasks");
  return r.ok ? { ok: true, note: r.message } : { ok: false, error: r.message };
}

export async function saveBotAction(id: string, patch: Pick<BotSettings, "enabled" | "autonomy" | "sender_email" | "notes" | "vesta_user_id" | "vesta_user_name" | "vesta_prod_user_id" | "vesta_prod_user_name">): Promise<ActionResult> {
  const me = await who();
  if (!me) return { ok: false, error: "Your session ended. Sign in again." };
  if (me !== "Mark" && me !== "Lorinn") return { ok: false, error: "Only Mark or Lorinn can change a bot." };
  if (!BOTS.some((b) => b.id === id)) return { ok: false, error: "Unknown bot." };
  if (!["off", "draft", "act_with_review", "act"].includes(patch.autonomy)) return { ok: false, error: "Unknown autonomy level." };
  if (patch.sender_email && !/^[^@\s]+@homeloanagents\.com$/i.test(patch.sender_email.trim())) return { ok: false, error: "Use an @homeloanagents.com address." };
  if (id === "lock_and_pricing" && patch.autonomy === "act") return { ok: false, error: "Lock & Pricing always needs Mark: it can't act on its own." };
  const vestaUser = patch.vesta_user_id?.trim() || null;
  const prodUser = patch.vesta_prod_user_id?.trim() || null;
  const guid = "a GUID, like 6db9be88-0160-4a4b-8910-b0a14944f7ae";
  if (vestaUser && !isVestaUserId(vestaUser)) return { ok: false, error: `The BETA Vesta user ID is ${guid}.` };
  if (prodUser && !isVestaUserId(prodUser)) return { ok: false, error: `The PROD Vesta user ID is ${guid}.` };
  if (prodUser && me !== "Mark") return { ok: false, error: "Only Mark can set a bot's PROD Vesta user." };
  if ((patch.autonomy === "act" || patch.autonomy === "act_with_review") && patch.enabled && !vestaUser && !prodUser) return { ok: false, error: "Give the bot a Vesta user to act as (BETA, PROD or both) before it can act in Vesta." };
  const fields = {
    enabled: patch.enabled,
    autonomy: patch.autonomy,
    sender_email: patch.sender_email?.trim() || null,
    notes: patch.notes,
    ...(patch.vesta_user_id !== undefined ? { vesta_user_id: vestaUser, vesta_user_name: patch.vesta_user_name?.trim() || null } : {}),
    ...(patch.vesta_prod_user_id !== undefined ? { vesta_prod_user_id: prodUser, vesta_prod_user_name: patch.vesta_prod_user_name?.trim() || null } : {}),
  };
  const r = await saveBotSettings(id, fields, me);
  revalidatePath("/settings/bots");
  return r ? { ok: false, error: r } : { ok: true };
}

export async function saveTaskSettingsAction(s: TaskSettings): Promise<ActionResult> {
  const me = await who();
  if (!me) return { ok: false, error: "Your session ended. Sign in again." };
  if (me !== "Mark") return { ok: false, error: "Only Mark can change these settings." };
  const days = [...new Set(s.calendar.openDays.filter((d) => d >= 0 && d <= 6))];
  if (!days.length) return { ok: false, error: "Pick at least one open day." };
  if (!(s.nudgeIntervalHours >= 12 && s.nudgeIntervalHours <= 96)) return { ok: false, error: "Follow-ups must be 12 to 96 hours apart." };
  if (!(s.maxNudges >= 1 && s.maxNudges <= 10)) return { ok: false, error: "Escalate after 1 to 10 follow-ups." };
  if (!(s.riskBusinessDays >= 0 && s.riskBusinessDays <= 10)) return { ok: false, error: "At-risk window must be 0 to 10 business days." };
  const r = await saveSettings({ ...s, calendar: { openDays: days, holidayRule: s.calendar.holidayRule } }, me);
  revalidatePath("/settings/tasks");
  return r ? { ok: false, error: r } : { ok: true };
}

// ── bot plans: the bot says what it will do in Vesta, a person OKs it, the bot does it ──

export async function proposePlanAction(loanRef: string, templateId: string): Promise<ActionResult> {
  const me = await who();
  if (!me) return { ok: false, error: "Your session ended. Sign in again." };
  const t = TEMPLATE_BY_ID.get(templateId);
  if (!t) return { ok: false, error: "Unknown task." };
  const [{ checklist }, bots, env] = await Promise.all([current(loanRef), loadBotSettings(), currentVestaEnv()]);
  const x = checklist.byId.get(templateId);
  if (!x) return { ok: false, error: "This task isn't on this loan's checklist." };
  const r = await proposeOne(loanRef, env, x, bots.get(t.owner_bot), me);
  revalidatePath("/inbox");
  return done(loanRef, r, "The bot wrote its plan. Review it in Inbox, Bot plans.");
}

/** A person asks the bot that owns the target stage to plan moving the loan there in Vesta. */
export async function proposeStageMoveAction(loanRef: string, from: string | null, to: string): Promise<ActionResult> {
  const me = await who();
  if (!me) return { ok: false, error: "Your session ended. Sign in again." };
  if (!/^v-/.test(loanRef)) return { ok: false, error: "Only Vesta loans have stages." };
  if (!to.trim() || to.length > 80) return { ok: false, error: "Pick a stage." };
  const [bots, env] = await Promise.all([loadBotSettings(), currentVestaEnv()]);
  const r = await proposeStageMove(loanRef, env, from, to.trim(), bots, me);
  revalidatePath("/inbox");
  return done(loanRef, r, `The bot wrote its plan to move the loan to ${to.trim()}. OK it in Inbox, Bot plans.`);
}

/**
 * BETA testing only: marks every open task of one Vesta stage done, and records test sign-offs
 * where a task needs them, so a test loan can be walked through the whole process without
 * clicking each task. Tasks are done in dependency order; a task still blocked by an earlier
 * stage is left open and counted. Every change is logged as a test run.
 */
export async function finishStageForTestAction(loanRef: string, stageIndex: number): Promise<ActionResult> {
  const me = await who();
  const env = await currentVestaEnv();
  if (!me) return { ok: false, error: "Your session ended. Sign in again." };
  if (env !== "beta") return { ok: false, error: "This test shortcut only works on BETA." };
  if (!canRunStageTest(me, env)) return { ok: false, error: `Only ${NA_APPROVERS.join(" or ")} can use the test shortcut.` };
  const stage = VESTA_STAGES[stageIndex];
  if (!stage) return { ok: false, error: "Unknown stage." };
  const owner = phaseOwner();
  const evidence = `BETA test run by ${me}`;
  let marked = 0;
  let left: string[] = [];
  for (let round = 0; round < 15; round++) {
    const { checklist } = await current(loanRef);
    const open = checklist.tasks.filter((x) => owner.get(x.t.phase) === stageIndex && !CLEARED.includes(x.status));
    const ready = open.filter((x) => !completionBlocker(x));
    left = open.filter((x) => completionBlocker(x)).map((x) => x.t.id);
    if (!ready.length) break;
    const at = new Date().toISOString();
    for (let i = 0; i < ready.length; i += 10) {
      const errs = await Promise.all(
        ready.slice(i, i + 10).map((x) => {
          const t = x.t;
          const need = t.id === "FN-04" ? 2 : t.human_required === "required" ? 1 : 0;
          const role = signoffRoles(t)[0] ?? "test";
          const signoffs: Signoff[] = Array.from({ length: need }, (_, n) => ({ by: `BETA test ${n + 1}`, role, at, name: me, note: "BETA test run" }));
          return recordTask(
            loanRef,
            t.id,
            {
              manual_status: "done",
              completed_at: at,
              completed_by: me,
              completed_by_kind: "person",
              completed_via: "outside_vesta",
              acting_vesta_user: null,
              evidence_ref: evidence,
              reopened_reason: null,
              ...(need ? { human_signoffs: signoffs, human_signoff_by: signoffs.at(-1)!.by, human_signoff_at: at } : {}),
            } as never,
            { kind: "status", actor: me, detail: { to: "done", evidence, done_by: "person", via: "outside_vesta", test_run: true, stage: stage.name, ...(need ? { test_signoffs: need } : {}) } },
          );
        }),
      );
      const err = errs.find(Boolean);
      if (err) return { ok: false, error: `Stopped after ${marked} tasks: ${err}` };
      marked += Math.min(10, ready.length - i);
    }
  }
  revalidatePath("/");
  return done(loanRef, null, `${stage.name}: marked ${marked} task${marked === 1 ? "" : "s"} done for the test.${left.length ? ` ${left.length} still wait on earlier stages (${left.slice(0, 5).join(", ")}${left.length > 5 ? ", …" : ""}).` : ""}`);
}

/** OKs several plans of the same kind; each still runs and is logged on its own. */
export async function decidePlansAction(ids: string[]): Promise<ActionResult> {
  if (ids.length > 20) return { ok: false, error: "OK at most 20 at a time." };
  const rows = await getSupabaseAdmin().from("bot_plans").select("id, bot, template_id").in("id", ids);
  if (rows.error) return { ok: false, error: rows.error.message };
  const ladder = await loadLadder();
  const off = ((rows.data ?? []) as Pick<BotPlan, "bot" | "template_id">[]).filter((p) => levelOf(ladder, planKey(p.bot, p.template_id)) !== "batch");
  if (off.length) return { ok: false, error: "This kind of plan is on one-by-one review. Mark can move it up in Settings, Bots once its score qualifies." };
  let ran = 0;
  const errors: string[] = [];
  for (const id of ids) {
    const r = await decidePlanAction(id, "approve");
    if (r.ok) ran += 1;
    else errors.push(r.error);
  }
  return errors.length && !ran ? { ok: false, error: errors[0] } : { ok: true, note: `${ran} of ${ids.length} ran.${errors.length ? ` ${Array.from(new Set(errors)).slice(0, 2).join(" · ")}` : ""}` };
}

export async function decidePlanAction(id: string, decision: "approve" | "reject", reason = ""): Promise<ActionResult> {
  const me = await who();
  if (!me) return { ok: false, error: "Your session ended. Sign in again." };
  const plan = await getSupabaseAdmin().from("bot_plans").select("bot, template_id").eq("id", id).maybeSingle();
  const key = plan.data ? planKey(plan.data.bot as string, plan.data.template_id as string) : null;
  if (decision === "reject") {
    const r = await rejectPlan(id, me, reason.trim());
    if (!r && key) await stepBack(key, `A plan was rejected (${me}): ${reason.trim() || "no reason"}`);
    revalidatePath("/inbox");
    return r ? { ok: false, error: r } : { ok: true, note: "Rejected. The bot won't do it." };
  }
  const bots = await loadBotSettings();
  const r = await approveAndRun({ id, person: me, bots, checklist: async (loanRef) => (await current(loanRef)).checklist });
  if (!r.ok && key && /fail/i.test(r.message)) await stepBack(key, `A plan failed when it ran: ${r.message.slice(0, 120)}`);
  revalidatePath("/inbox");
  return r.ok ? { ok: true, note: r.message } : { ok: false, error: r.message };
}

/**
 * Moves a message type or plan kind on the autonomy ladder. Only Mark moves one up, and only
 * when its score clears the bar; Mark or Lorinn may move one back down at any time.
 */
export async function setLadderAction(key: string, to: Level): Promise<ActionResult> {
  const me = await who();
  if (!me) return { ok: false, error: "Your session ended. Sign in again." };
  if (!/^(msg|plan):/.test(key) || !["single", "batch"].includes(to)) return { ok: false, error: "Unknown ladder rung." };
  if (to === "batch") {
    if (me !== "Mark") return { ok: false, error: "Only Mark moves a bot up the ladder." };
    const { scores } = await loadScores({ bot: (x) => x, task: (x) => x });
    const score = scores.find((x) => x.key === key);
    const q = score ? qualifies(score) : { ok: false, why: `Needs ${BAR.minReviewed} reviewed first` };
    if (!q.ok) return { ok: false, error: q.why };
  } else if (me !== "Mark" && me !== "Lorinn") return { ok: false, error: "Only Mark or Lorinn can change the ladder." };
  const err = await setLevel(key, to, me, to === "batch" ? "Moved up: score cleared the bar" : "Moved back by hand");
  revalidatePath("/settings/bots");
  return err ? { ok: false, error: err } : { ok: true, note: to === "batch" ? "Moved to batch review." : "Back to one by one." };
}
