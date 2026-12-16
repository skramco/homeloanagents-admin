/**
 * Hourly task sweep: for each active HLA loan, reads the full Vesta loan (from the copy the
 * pipeline sync saves; from Vesta only when there is no copy table), recomputes its
 * checklist (due dates, blocking, reopened rolling windows, nudges due) and saves it, logging
 * every change. Called by netlify/functions/task-sweep.mts with CRON_SECRET.
 *
 * Borrower follow-ups are not sent from here: they ride in the borrower's daily update, which a
 * person approves in the Inbox. Bots that act in Vesta write their plans here (lib/tasks/plans.ts);
 * nothing runs until a person OKs a plan in Inbox, Bot plans, except tasks a person set to
 * "Always" on the loan page (internal work only; lib/tasks/auto.ts).
 */

import { activeLoan } from "@/lib/tasks/stages";
import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { backgroundVestaEnv } from "@/lib/vesta/view-settings";
import { pipelineFor } from "@/lib/vesta/sync";
import { loadCachedDetails, vestaIdOfLoan } from "@/lib/vesta/loan-cache";
import { vestaFetch } from "@/lib/vesta/config";
import { checklistForLoan } from "@/lib/tasks/service";
import { loadBotSettings, tasksDb } from "@/lib/tasks/store";
import { proposePlans } from "@/lib/tasks/plans";
import { loadAuto, runAlways } from "@/lib/tasks/auto";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Netlify functions stop after about 26 seconds, so each run takes a slice of the active loans
// (rotating every hour) and stops starting new loans after 18 seconds.
const PER_RUN = 24;
const CONCURRENCY = 6;
const BUDGET_MS = 18_000;

function authorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  const given = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!secret || given.length !== secret.length) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(secret));
}

export async function POST(req: Request) {
  if (!authorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const db = await tasksDb();
  if (!db.ok) return NextResponse.json({ ok: false, error: db.why }, { status: 503 });
  const env = await backgroundVestaEnv();
  const pipe = await pipelineFor(env);
  if (pipe.error) return NextResponse.json({ ok: false, error: pipe.error }, { status: 502 });
  const all = pipe.loans.filter((l) => activeLoan(l));
  const start = all.length > PER_RUN ? (new Date().getUTCHours() * PER_RUN) % all.length : 0;
  const active = [...all.slice(start), ...all.slice(0, start)].slice(0, PER_RUN);
  const [bots, auto] = await Promise.all([loadBotSettings(), loadAuto()]);
  const saved = await loadCachedDetails(env, active.map(vestaIdOfLoan));
  let vestaCalls = 0;
  const results: { loan: string; ok: boolean; late?: number; plans?: number; always?: number; error?: string }[] = [];
  const began = Date.now();
  let next = 0;
  const one = async (loan: (typeof active)[number]) => {
    try {
      let vLoan: Record<string, unknown> | null = null;
      let status: number | null = null;
      if (saved.available) {
        vLoan = saved.byId.get(vestaIdOfLoan(loan))?.loan ?? null;
      } else {
        vestaCalls++;
        const res = await vestaFetch(`/loans/${encodeURIComponent(loan.id.replace(/^v-/, ""))}`, { signal: AbortSignal.timeout(15_000) }, env);
        vLoan = res.ok ? ((await res.json()) as Record<string, unknown>) : null;
        status = res.ok ? null : res.status;
      }
      const r = await checklistForLoan(loan, vLoan, { env, actor: "sweep" });
      const plans = vLoan && !r.saveError ? await proposePlans(loan.id, env, r.checklist, bots).catch(() => 0) : 0;
      // Tasks with "Always" on (internal work only): the bot does them now.
      const always = vLoan && !r.saveError ? await runAlways(loan.id, env, r.checklist, bots, auto).catch(() => 0) : 0;
      results.push({ loan: loan.id, ok: !r.saveError, late: r.checklist.summary.late, plans, always, error: r.saveError ?? (status ? `Vesta ${status}` : vLoan ? undefined : "No saved Vesta details yet") });
    } catch (e) {
      results.push({ loan: loan.id, ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  };
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (next < active.length && Date.now() - began < BUDGET_MS) await one(active[next++]);
    }),
  );
  return NextResponse.json({ ok: true, env, source: saved.available ? "saved" : "vesta", vestaCalls, active: all.length, swept: results.length, results });
}
