/**
 * The autonomy ladder: how much a person must read before a bot's work goes out, per message
 * type and per bot plan kind (bot × task). Mark's rule (Dec 2 2026, "Batch review, nothing
 * automatic"): nothing goes out or changes in Vesta without a person, so the top rung is batch
 * review with a random spot-check. Only Mark moves a rung up, and only once its score qualifies.
 * A failed spot-check, a rejected plan or a failed plan steps it back down at once.
 *
 * Stored in task_settings under key "ladder", so it needs no new migration.
 */

import { getSupabaseAdmin } from "./supabase/admin";
import { supabaseConfigured } from "./reviews";

import type { Level } from "./ladder-labels";
export { LEVEL_LABEL, LEVEL_NOTE, type Level } from "./ladder-labels";

export type LadderEntry = { level: Level; by: string; at: string; why: string };
export type LadderChange = { key: string; from: Level; to: Level; by: string; at: string; why: string };
export type Ladder = { available: boolean; why: string | null; levels: Record<string, LadderEntry>; history: LadderChange[] };

export const msgKey = (taskType: string) => `msg:${taskType}`;
export const planKey = (bot: string, templateId: string) => `plan:${bot}:${templateId}`;

/** What a message type or plan kind needs before Mark may move it to batch review. */
export const BAR = { minReviewed: 20, minRate: 0.95, lastClean: 10 };

const KEY = "ladder";
const empty = (why: string | null): Ladder => ({ available: false, why, levels: {}, history: [] });

export async function loadLadder(): Promise<Ladder> {
  if (!supabaseConfigured()) return empty("Supabase isn't set up.");
  const r = await getSupabaseAdmin().from("task_settings").select("value").eq("key", KEY).maybeSingle();
  if (r.error) return empty(`The task_settings table isn't available: ${r.error.message}`);
  const v = (r.data?.value ?? {}) as Partial<Ladder>;
  return { available: true, why: null, levels: v.levels ?? {}, history: v.history ?? [] };
}

export const levelOf = (ladder: Ladder, key: string): Level => ladder.levels[key]?.level ?? "single";

/** Moves one rung. Returns an error, or null. Keeps the last 200 changes. */
export async function setLevel(key: string, to: Level, by: string, why: string): Promise<string | null> {
  const ladder = await loadLadder();
  if (!ladder.available) return ladder.why;
  const from = levelOf(ladder, key);
  if (from === to) return null;
  const at = new Date().toISOString();
  const levels = { ...ladder.levels, [key]: { level: to, by, at, why } };
  const history = [{ key, from, to, by, at, why }, ...ladder.history].slice(0, 200);
  const r = await getSupabaseAdmin().from("task_settings").upsert({ key: KEY, value: { levels, history }, updated_by: by, updated_at: at });
  return r.error?.message ?? null;
}

/** Steps a rung back to one by one if it is above it. Never throws. */
export async function stepBack(key: string, why: string): Promise<void> {
  try {
    const ladder = await loadLadder();
    if (ladder.available && levelOf(ladder, key) !== "single") await setLevel(key, "single", "Automatic", why);
  } catch {
    /* best effort */
  }
}

export type Score = {
  key: string;
  label: string;
  kind: "message" | "plan";
  reviewed: number;
  clean: number;
  edited: number;
  rejected: number;
  failed: number;
  /** Outcomes, newest first: true when right as written. */
  recent: boolean[];
  categories: Record<string, number>;
  last: string | null;
};

export const rate = (s: Score) => (s.reviewed ? s.clean / s.reviewed : 0);

/** Whether a score clears the bar to move up, and if not, why. */
export function qualifies(s: Score): { ok: boolean; why: string } {
  if (s.reviewed < BAR.minReviewed) return { ok: false, why: `${BAR.minReviewed - s.reviewed} more reviewed before it can move up` };
  if (rate(s) < BAR.minRate) return { ok: false, why: `${Math.round(rate(s) * 100)}% right as written; needs ${BAR.minRate * 100}%` };
  if (s.recent.slice(0, BAR.lastClean).some((x) => !x)) return { ok: false, why: `One of the last ${BAR.lastClean} needed a change` };
  return { ok: true, why: "Qualifies for batch review" };
}

/** Scores over the last 30 days, from people's reviews of messages and decisions on bot plans. */
export async function loadScores(names: { bot: (id: string) => string; task: (id: string) => string }): Promise<{ available: boolean; scores: Score[] }> {
  if (!supabaseConfigured()) return { available: false, scores: [] };
  const db = getSupabaseAdmin();
  const since = new Date(Date.now() - 30 * 86400_000).toISOString();
  const scores = new Map<string, Score>();
  const get = (key: string, label: string, kind: Score["kind"]) => {
    let s = scores.get(key);
    if (!s) scores.set(key, (s = { key, label, kind, reviewed: 0, clean: 0, edited: 0, rejected: 0, failed: 0, recent: [], categories: {}, last: null }));
    return s;
  };

  let msgs = await db.from("outbound_messages").select("task_type, outcome, reject_category, reviewed_at").gte("reviewed_at", since).order("reviewed_at", { ascending: false }).limit(5000);
  if (msgs.error) msgs = (await db.from("outbound_messages").select("task_type, outcome, reviewed_at").gte("reviewed_at", since).order("reviewed_at", { ascending: false }).limit(5000)) as typeof msgs;
  for (const m of (msgs.data ?? []) as { task_type: string; outcome: string; reject_category?: string | null; reviewed_at: string }[]) {
    const s = get(msgKey(m.task_type), m.task_type, "message");
    s.reviewed += 1;
    s.last ??= m.reviewed_at;
    const ok = m.outcome === "approved";
    s.recent.push(ok);
    if (ok) s.clean += 1;
    else if (m.outcome === "edited") s.edited += 1;
    else {
      s.rejected += 1;
      const c = m.reject_category || "No reason given";
      s.categories[c] = (s.categories[c] ?? 0) + 1;
    }
  }

  const plans = await db.from("bot_plans").select("bot, template_id, status, decided_at, reject_reason").gte("proposed_at", since).in("status", ["done", "failed", "rejected"]).order("decided_at", { ascending: false }).limit(5000);
  for (const p of (plans.data ?? []) as { bot: string; template_id: string; status: string; decided_at: string | null; reject_reason: string | null }[]) {
    const s = get(planKey(p.bot, p.template_id), `${names.bot(p.bot)}: ${names.task(p.template_id)}`, "plan");
    s.reviewed += 1;
    s.last ??= p.decided_at;
    const ok = p.status === "done";
    s.recent.push(ok);
    if (ok) s.clean += 1;
    else if (p.status === "failed") s.failed += 1;
    else {
      s.rejected += 1;
      const c = p.reject_reason?.slice(0, 60) || "No reason given";
      s.categories[c] = (s.categories[c] ?? 0) + 1;
    }
  }
  return { available: !msgs.error, scores: Array.from(scores.values()).sort((a, b) => b.reviewed - a.reviewed) };
}
