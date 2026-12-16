/**
 * Saves and loads loan task state in Supabase (migration 20261130010000_loan_tasks.sql).
 * Everything degrades to "not saved" when Supabase or the tables aren't there yet, so the
 * pages still show each loan's checklist, computed live.
 */

import { getSupabaseAdmin } from "../supabase/admin";
import { DEFAULT_SETTINGS, type Checklist, type ComputedTask, type DoerKind, type DoneVia, type Signoff, type TaskRow, type TaskSettings, type TaskStatus } from "./engine";
import { endOfDayLA } from "./calendar";
import type { FactOverrides, LoanFacts } from "./facts";
import { BOTS, SCHEMA_VERSION, TASK_MAP } from "./map";

export type DbState = { ok: true } | { ok: false; why: string };

const configured = () => Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
const missing = (e: { code?: string; message?: string } | null) => Boolean(e && (e.code === "42P01" || e.code === "PGRST205" || /does not exist|schema cache/i.test(e.message ?? "")));

let dbCache: { at: number; state: DbState } | null = null;
/** Whether the task tables are there. Checked at most once a minute per server. */
export async function tasksDb(): Promise<DbState> {
  if (!configured()) return { ok: false, why: "Supabase isn't set up for the admin app." };
  if (dbCache && Date.now() - dbCache.at < 60_000) return dbCache.state;
  const r = await getSupabaseAdmin().from("loan_tasks").select("loan_ref", { head: true, count: "exact" }).limit(1);
  const state: DbState = r.error
    ? { ok: false, why: missing(r.error) ? "The loan task tables aren't in Supabase yet (migration 20261130010000_loan_tasks.sql)." : `Supabase: ${r.error.message}` }
    : { ok: true };
  dbCache = { at: Date.now(), state };
  return state;
}

// ── settings ──

export async function loadSettings(): Promise<TaskSettings> {
  const db = await tasksDb();
  if (!db.ok) return DEFAULT_SETTINGS;
  const r = await getSupabaseAdmin().from("task_settings").select("value").eq("key", "engine").maybeSingle();
  const v = (r.data?.value ?? {}) as Partial<TaskSettings>;
  return { ...DEFAULT_SETTINGS, ...v, calendar: { ...DEFAULT_SETTINGS.calendar, ...(v.calendar ?? {}) } };
}

export async function saveSettings(s: TaskSettings, by: string): Promise<string | null> {
  const db = await tasksDb();
  if (!db.ok) return db.why;
  const r = await getSupabaseAdmin().from("task_settings").upsert({ key: "engine", value: s, updated_by: by, updated_at: new Date().toISOString() });
  return r.error?.message ?? null;
}

// ── per-loan state ──

type DbTaskRow = {
  loan_ref: string;
  template_id: string;
  status: TaskStatus;
  manual_status: TaskStatus | null;
  completed_at: string | null;
  completed_by: string | null;
  completed_by_kind?: DoerKind | null;
  completed_via?: DoneVia | null;
  acting_vesta_user?: string | null;
  evidence_ref: string | null;
  human_signoffs: Signoff[] | null;
  waived_reason: string | null;
  waived_by: string | null;
  na_reason: string | null;
  na_by: string | null;
  nudge_count: number;
  last_nudge_at: string | null;
  next_nudge_at: string | null;
  assigned_human: string | null;
  window_start: string | null;
  due_at: string | null;
  reopened_reason: string | null;
  status_since?: string | null;
};

const BASE_COLS =
  "loan_ref, template_id, status, manual_status, completed_at, completed_by, evidence_ref, human_signoffs, waived_reason, waived_by, na_reason, na_by, nudge_count, last_nudge_at, next_nudge_at, assigned_human, window_start, due_at, reopened_reason";
/** Who-did-it columns from migration 20261130020000_task_completion.sql. */
const DOER_KEYS = ["completed_by_kind", "completed_via", "acting_vesta_user"] as const;

let doerCache: { at: number; ok: boolean } | null = null;
/** Whether the who-did-it columns are there yet. Checked at most once a minute per server. */
export async function doerColumns(): Promise<boolean> {
  if (doerCache && Date.now() - doerCache.at < 60_000) return doerCache.ok;
  const r = await getSupabaseAdmin().from("loan_tasks").select(DOER_KEYS.join(", ")).limit(1);
  doerCache = { at: Date.now(), ok: !r.error };
  return doerCache.ok;
}
let sinceCache: { at: number; ok: boolean } | null = null;
/** Whether loan_tasks.status_since is there yet (migration 20261202010000_loan_tracking.sql). */
export async function sinceColumn(): Promise<boolean> {
  if (sinceCache && Date.now() - sinceCache.at < 60_000) return sinceCache.ok;
  const r = await getSupabaseAdmin().from("loan_tasks").select("status_since").limit(1);
  sinceCache = { at: Date.now(), ok: !r.error };
  return sinceCache.ok;
}
const taskCols = async () => {
  const [doers, since] = await Promise.all([doerColumns(), sinceColumn()]);
  return [BASE_COLS, doers ? DOER_KEYS.join(", ") : null, since ? "status_since" : null].filter(Boolean).join(", ");
};
/** Drops the who-did-it fields when the columns aren't there yet (the event log still has them). */
const fitPatch = async <T extends Record<string, unknown>>(patch: T): Promise<T> => {
  const [doers, since] = await Promise.all([doerColumns(), sinceColumn()]);
  const out = { ...patch };
  if (!doers) for (const k of DOER_KEYS) delete out[k];
  if (since && "manual_status" in out) (out as Record<string, unknown>).status_since = new Date().toISOString();
  if (!since) delete (out as Record<string, unknown>).status_since;
  return out;
};

function toRow(r: DbTaskRow): TaskRow {
  return {
    template_id: r.template_id,
    status: r.manual_status,
    completed_at: r.completed_at,
    completed_by: r.completed_by,
    completed_by_kind: r.completed_by_kind ?? null,
    completed_via: r.completed_via ?? null,
    acting_vesta_user: r.acting_vesta_user ?? null,
    evidence_ref: r.evidence_ref,
    signoffs: r.human_signoffs ?? [],
    waived_reason: r.waived_reason,
    waived_by: r.waived_by,
    na_reason: r.na_reason,
    na_by: r.na_by,
    nudge_count: r.nudge_count ?? 0,
    last_nudge_at: r.last_nudge_at,
    next_nudge_at: r.next_nudge_at,
    assigned_human: r.assigned_human,
    window_start: r.window_start,
    due_at: r.due_at,
    reopened_reason: r.reopened_reason,
    status_since: r.status_since ?? null,
  };
}

export type TaskEvent = { id: number; template_id: string | null; kind: string; actor: string; detail: Record<string, unknown>; at: string };

export type LoanTaskState = {
  overrides: FactOverrides;
  facts: LoanFacts | null;
  rows: TaskRow[];
  /** Computed status as last saved, to spot changes. */
  savedStatus: Record<string, TaskStatus>;
  events: TaskEvent[];
};

const EMPTY_STATE: LoanTaskState = { overrides: {}, facts: null, rows: [], savedStatus: {}, events: [] };

export async function loadLoanTaskState(loanRef: string): Promise<LoanTaskState> {
  const db = await tasksDb();
  if (!db.ok) return EMPTY_STATE;
  const s = getSupabaseAdmin();
  const cols = await taskCols();
  const [head, rows, events] = await Promise.all([
    s.from("loan_checklists").select("facts, fact_overrides").eq("loan_ref", loanRef).maybeSingle(),
    s.from("loan_tasks").select(cols).eq("loan_ref", loanRef),
    s.from("loan_task_events").select("id, template_id, kind, actor, detail, at").eq("loan_ref", loanRef).order("at", { ascending: false }).limit(300),
  ]);
  const list = (rows.data ?? []) as unknown as DbTaskRow[];
  return {
    overrides: (head.data?.fact_overrides ?? {}) as FactOverrides,
    facts: (head.data?.facts as LoanFacts | undefined) ?? null,
    rows: list.map(toRow),
    savedStatus: Object.fromEntries(list.map((r) => [r.template_id, r.status])),
    events: (events.data ?? []) as TaskEvent[],
  };
}

/** Overrides and rows for many loans at once (pipeline and queues). */
export type SavedLoanState = { overrides: FactOverrides; rows: TaskRow[]; facts: LoanFacts | null; updatedAt: string | null };

export async function loadManyLoanStates(loanRefs: string[]): Promise<Map<string, SavedLoanState>> {
  const out = new Map<string, SavedLoanState>();
  const db = await tasksDb();
  if (!db.ok || !loanRefs.length) return out;
  const s = getSupabaseAdmin();
  const cols = await taskCols();
  for (let i = 0; i < loanRefs.length; i += 40) {
    const refs = loanRefs.slice(i, i + 40);
    const [heads, rows] = await Promise.all([
      s.from("loan_checklists").select("loan_ref, fact_overrides, facts, updated_at").in("loan_ref", refs),
      // Only rows with something recorded matter for recomputing.
      s.from("loan_tasks").select(cols).in("loan_ref", refs).or("manual_status.not.is.null,nudge_count.gt.0,human_signoff_at.not.is.null"),
    ]);
    for (const h of (heads.data ?? []) as { loan_ref: string; fact_overrides: FactOverrides; facts: LoanFacts | null; updated_at: string }[]) {
      out.set(h.loan_ref, { overrides: h.fact_overrides ?? {}, rows: [], facts: h.facts && Object.keys(h.facts).length ? h.facts : null, updatedAt: h.updated_at });
    }
    for (const r of (rows.data ?? []) as unknown as DbTaskRow[]) {
      const e = out.get(r.loan_ref) ?? { overrides: {}, rows: [], facts: null, updatedAt: null };
      e.rows.push(toRow(r));
      out.set(r.loan_ref, e);
    }
  }
  return out;
}

const dueAt = (x: ComputedTask) => (x.dueDate ? endOfDayLA(x.dueDate) : null);

/**
 * Saves a computed checklist: one row per task, plus an event for every status change and
 * every moved due date (old and new), so a recompute is always on record.
 */
export async function saveChecklist(args: {
  loanRef: string;
  env: string;
  borrowerName: string;
  vestaFacts: LoanFacts;
  checklist: Checklist;
  previous: LoanTaskState;
  actor: string;
}): Promise<string | null> {
  const db = await tasksDb();
  if (!db.ok) return db.why;
  const { loanRef, checklist, previous } = args;
  const s = getSupabaseAdmin();
  const now = new Date().toISOString();
  const head = await s.from("loan_checklists").upsert({
    loan_ref: loanRef,
    vesta_env: args.env === "prod" ? "prod" : "beta",
    schema_version: SCHEMA_VERSION,
    borrower_name: args.borrowerName,
    facts: args.vestaFacts,
    summary: { ...checklist.summary, keyDates: checklist.keyDates.filter((k) => k.date).map((k) => ({ key: k.key, label: k.label, date: k.date, tone: k.tone })) },
    updated_at: now,
  });
  if (head.error) return head.error.message;

  const prevRows = new Map(previous.rows.map((r) => [r.template_id, r]));
  const [doers, since] = await Promise.all([doerColumns(), sinceColumn()]);
  const events: Record<string, unknown>[] = [];
  const old = previous.facts?.dates ?? {};
  const moved = (["application_date", "closing_date", "funding_date", "lock_expires_at", "le_delivered_at"] as const).filter((k) => previous.facts && old[k] !== checklist.facts.dates[k]);
  if (moved.length) {
    events.push({ loan_ref: loanRef, template_id: null, kind: "recompute", actor: args.actor, detail: { changed: Object.fromEntries(moved.map((k) => [k, { from: old[k] ?? null, to: checklist.facts.dates[k] ?? null }])) } });
  }
  const upserts = checklist.tasks.map((x) => {
    const prev = prevRows.get(x.t.id);
    const was = previous.savedStatus[x.t.id];
    const due = dueAt(x);
    if (was && was !== x.status) events.push({ loan_ref: loanRef, template_id: x.t.id, kind: "status", actor: args.actor, detail: { from: was, to: x.status, note: x.note } });
    if (prev?.due_at && due && prev.due_at.slice(0, 10) !== due.slice(0, 10)) events.push({ loan_ref: loanRef, template_id: x.t.id, kind: "recompute", actor: args.actor, detail: { due_from: prev.due_at.slice(0, 10), due_to: x.dueDate } });
    if (x.reopened && prev?.status === "done") events.push({ loan_ref: loanRef, template_id: x.t.id, kind: "reopen", actor: "system", detail: { reason: x.reopened } });
    const reopenedNow = Boolean(x.reopened && prev?.status === "done");
    return {
      loan_ref: loanRef,
      template_id: x.t.id,
      schema_version: SCHEMA_VERSION,
      status: x.status,
      manual_status: reopenedNow ? null : prev?.status ?? null,
      owner_bot: x.t.owner_bot,
      assigned_human: prev?.assigned_human ?? null,
      window_start: x.windowStart,
      due_at: due,
      due_basis: x.dueBasis,
      hard_gate: x.t.hard_gate,
      late: x.late,
      completed_at: x.status === "done" ? (x.completedAt?.length === 10 ? endOfDayLA(x.completedAt) : x.completedAt) : reopenedNow ? null : prev?.completed_at ?? null,
      completed_by: x.status === "done" ? x.completedBy : reopenedNow ? null : prev?.completed_by ?? null,
      evidence_ref: x.evidence ? `vesta:${x.evidence.label}=${x.evidence.date}` : prev?.evidence_ref ?? null,
      human_signoffs: prev?.signoffs ?? [],
      human_signoff_by: prev?.signoffs?.at(-1)?.by ?? null,
      human_signoff_at: prev?.signoffs?.at(-1)?.at ?? null,
      waived_reason: prev?.waived_reason ?? null,
      waived_by: prev?.waived_by ?? null,
      na_reason: x.status === "not_applicable" ? x.note : null,
      na_by: prev?.na_by ?? null,
      reopened_reason: x.reopened ?? (reopenedNow ? null : prev?.reopened_reason ?? null),
      nudge_count: prev?.nudge_count ?? 0,
      last_nudge_at: prev?.last_nudge_at ?? null,
      next_nudge_at: x.nudge?.next ?? null,
      ...(since ? { status_since: was && was === x.status ? prev?.status_since ?? now : now } : {}),
      // Who did the work: kept as recorded, set to Vesta when Vesta's data proved it, cleared on
      // reopen. Every row carries all three, since a batch upsert fills missing keys with null.
      ...(doers
        ? reopenedNow
          ? { completed_by_kind: null, completed_via: null, acting_vesta_user: null }
          : x.status === "done" && x.doneBy && !prev?.completed_by_kind
            ? { completed_by_kind: x.doneBy.kind, completed_via: x.doneBy.via, acting_vesta_user: x.doneBy.actingAs }
            : { completed_by_kind: prev?.completed_by_kind ?? null, completed_via: prev?.completed_via ?? null, acting_vesta_user: prev?.acting_vesta_user ?? null }
        : {}),
      updated_at: now,
    };
  });
  for (let i = 0; i < upserts.length; i += 200) {
    const r = await s.from("loan_tasks").upsert(upserts.slice(i, i + 200), { onConflict: "loan_ref,template_id" });
    if (r.error) return r.error.message;
  }
  if (events.length) await s.from("loan_task_events").insert(events.slice(0, 500));
  return null;
}

/** Writes what a person or bot did to one task, and logs it. */
export async function recordTask(loanRef: string, templateId: string, patch: Partial<DbTaskRow>, event: { kind: string; actor: string; detail: Record<string, unknown> }): Promise<string | null> {
  const db = await tasksDb();
  if (!db.ok) return db.why;
  const s = getSupabaseAdmin();
  const r = await s.from("loan_tasks").update({ ...(await fitPatch(patch)), updated_at: new Date().toISOString() }).eq("loan_ref", loanRef).eq("template_id", templateId).select("template_id");
  if (r.error) return r.error.message;
  if (!r.data?.length) return "This loan's checklist hasn't been saved yet. Open the loan once, then try again.";
  await s.from("loan_task_events").insert({ loan_ref: loanRef, template_id: templateId, ...event });
  return null;
}

/** One more line in the task's append-only log. */
export async function recordTaskEvent(loanRef: string, templateId: string, event: { kind: string; actor: string; detail: Record<string, unknown> }): Promise<void> {
  const db = await tasksDb();
  if (!db.ok) return;
  await getSupabaseAdmin().from("loan_task_events").insert({ loan_ref: loanRef, template_id: templateId, ...event });
}

/**
 * Records that a bot did a task's work through the Vesta API, acting as a Vesta user (x-userId).
 * Vesta shows only that user, so this row and its event are the record of what the bot did.
 * A task that needs a human sign-off stays "needs a person" until someone signs off.
 */
export async function recordBotDone(loanRef: string, templateId: string, bot: { id: string; name: string }, actingAs: { id: string; name: string | null }, evidence: string, call?: { method: string; path: string; status: number }): Promise<string | null> {
  return recordTask(
    loanRef,
    templateId,
    { manual_status: "done", completed_at: new Date().toISOString(), completed_by: bot.name, completed_by_kind: "bot", completed_via: "vesta_api", acting_vesta_user: actingAs.name ? `${actingAs.name} (${actingAs.id})` : actingAs.id, evidence_ref: evidence, reopened_reason: null },
    { kind: "status", actor: `bot:${bot.id}`, detail: { to: "done", evidence, done_by: "bot", bot: bot.id, via: "vesta_api", acting_as_vesta_user: actingAs.id, acting_as_name: actingAs.name, ...(call ? { call } : {}) } },
  );
}

export async function saveOverrides(loanRef: string, overrides: FactOverrides, event: { actor: string; detail: Record<string, unknown> } | { actor: string; detail: Record<string, unknown> }[]): Promise<string | null> {
  const db = await tasksDb();
  if (!db.ok) return db.why;
  const s = getSupabaseAdmin();
  const r = await s.from("loan_checklists").update({ fact_overrides: overrides, updated_at: new Date().toISOString() }).eq("loan_ref", loanRef).select("loan_ref");
  if (r.error) return r.error.message;
  if (!r.data?.length) return "This loan's checklist hasn't been saved yet. Open the loan once, then try again.";
  const events = Array.isArray(event) ? event : [event];
  if (events.length) await s.from("loan_task_events").insert(events.map((e) => ({ loan_ref: loanRef, template_id: null, kind: "fact", ...e })));
  return null;
}

/** Records follow-ups sent for these tasks (for example in a borrower's daily update). */
export async function recordNudges(loanRef: string, templateIds: string[], via: string, actor: string, settings?: TaskSettings): Promise<void> {
  const db = await tasksDb();
  if (!db.ok || !templateIds.length) return;
  const s = getSupabaseAdmin();
  const cfg = settings ?? (await loadSettings());
  const r = await s.from("loan_tasks").select("template_id, nudge_count").eq("loan_ref", loanRef).in("template_id", templateIds);
  const now = new Date();
  const next = new Date(now.getTime() + cfg.nudgeIntervalHours * 3600_000).toISOString();
  for (const row of (r.data ?? []) as { template_id: string; nudge_count: number }[]) {
    await s.from("loan_tasks").update({ nudge_count: (row.nudge_count ?? 0) + 1, last_nudge_at: now.toISOString(), next_nudge_at: next }).eq("loan_ref", loanRef).eq("template_id", row.template_id);
  }
  await s.from("loan_task_events").insert(templateIds.map((id) => ({ loan_ref: loanRef, template_id: id, kind: "nudge", actor, detail: { via } })));
}

// ── seeding the task map ──

export async function seedTaskMap(actor: string): Promise<{ ok: boolean; message: string }> {
  const db = await tasksDb();
  if (!db.ok) return { ok: false, message: db.why };
  const s = getSupabaseAdmin();
  const v = SCHEMA_VERSION;
  const templates = TASK_MAP.tasks.map((t) => ({
    id: t.id,
    schema_version: v,
    phase_order: t.phase_order,
    owner_bot: t.owner_bot,
    states: t.states === "ALL" ? ["ALL"] : t.states,
    loan_types: t.loan_types,
    hard_gate: t.hard_gate,
    data: t,
  }));
  const dev = new Map(TASK_MAP.state_deviations.map((d) => [d.code, d]));
  const states = TASK_MAP.states.map((st) => ({
    code: st.code,
    schema_version: v,
    authority: st.authority,
    effective_date: st.effective_date,
    ta_expires_no_later_than: st.ta_expires_no_later_than,
    data: { ...st, deviation: dev.get(st.code) ?? null },
  }));
  const steps = [
    await s.from("task_templates").upsert(templates, { onConflict: "id,schema_version" }),
    await s.from("task_state_rules").upsert(states, { onConflict: "code,schema_version" }),
    await s.from("task_sources").upsert(TASK_MAP.sources, { onConflict: "id" }),
    // Bot definitions only; management fields (enabled, autonomy, sender) are left as they are.
    await s.from("task_bots").upsert(BOTS.map((b) => ({ id: b.id, name: b.name, owns: b.owns, human_supervisor: b.human_supervisor, task_ids: b.task_ids })), { onConflict: "id" }),
  ];
  const err = steps.find((x) => x.error)?.error;
  if (err) return { ok: false, message: err.message };
  await s.from("loan_task_events").insert({ loan_ref: "_task_map", template_id: null, kind: "seed", actor, detail: { schema_version: v, templates: templates.length } });
  return { ok: true, message: `Loaded ${templates.length} task templates, ${states.length} states, ${TASK_MAP.sources.length} sources and ${BOTS.length} bots (schema ${v}).` };
}

export async function seededVersion(): Promise<{ version: string | null; count: number }> {
  const db = await tasksDb();
  if (!db.ok) return { version: null, count: 0 };
  const r = await getSupabaseAdmin().from("task_templates").select("id", { count: "exact", head: true }).eq("schema_version", SCHEMA_VERSION);
  return { version: r.count ? SCHEMA_VERSION : null, count: r.count ?? 0 };
}

// ── bots ──

export type BotSettings = {
  id: string;
  enabled: boolean;
  autonomy: "off" | "draft" | "act_with_review" | "act";
  sender_email: string | null;
  notes: string | null;
  /** The Vesta user the bot acts as through the API (sent as x-userId), and that user's name. */
  vesta_user_id?: string | null;
  vesta_user_name?: string | null;
  /** PROD user IDs differ from BETA's. */
  vesta_prod_user_id?: string | null;
  vesta_prod_user_name?: string | null;
  updated_by: string | null;
  updated_at: string | null;
};

export async function loadBotSettings(): Promise<Map<string, BotSettings>> {
  const db = await tasksDb();
  if (!db.ok) return new Map();
  const base = "id, enabled, autonomy, sender_email, notes, updated_by, updated_at";
  let r = await getSupabaseAdmin().from("task_bots").select(`${base}, vesta_user_id, vesta_user_name, vesta_prod_user_id, vesta_prod_user_name`);
  if (r.error) r = (await getSupabaseAdmin().from("task_bots").select(`${base}, vesta_user_id, vesta_user_name`)) as typeof r;
  if (r.error) r = (await getSupabaseAdmin().from("task_bots").select(base)) as typeof r;
  return new Map(((r.data ?? []) as BotSettings[]).map((b) => [b.id, b]));
}

export async function saveBotSettings(id: string, patch: Partial<Omit<BotSettings, "id">>, by: string): Promise<string | null> {
  const db = await tasksDb();
  if (!db.ok) return db.why;
  const bot = BOTS.find((b) => b.id === id);
  if (!bot) return "Unknown bot.";
  const r = await getSupabaseAdmin()
    .from("task_bots")
    .upsert({ id, name: bot.name, owns: bot.owns, human_supervisor: bot.human_supervisor, task_ids: bot.task_ids, ...patch, updated_by: by, updated_at: new Date().toISOString() }, { onConflict: "id" });
  if (r.error) return /vesta_prod_user/.test(r.error.message) ? "Run the Supabase migration 20261130040000_bot_prod_users.sql first, then save the PROD Vesta user again." : /vesta_user/.test(r.error.message) ? "Run the Supabase migration 20261130020000_task_completion.sql first, then save the Vesta user again." : r.error.message;
  await getSupabaseAdmin().from("loan_task_events").insert({ loan_ref: "_bots", template_id: null, kind: "bot", actor: by, detail: { bot: id, ...patch } });
  return null;
}
