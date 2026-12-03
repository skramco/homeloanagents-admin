/**
 * Background drafter: builds today's daily updates and agent emails for every active HLA loan
 * and saves them (lib/draft-store.ts), a slice per run, so the Inbox and Decisions never wait on
 * Vesta for hundreds of loans. Loans drafted more than 4 hours ago are redrafted after every
 * loan has been drafted once today. Called by netlify/functions/drafts-build.mts with CRON_SECRET.
 * Nothing is sent from here: every draft still waits for a person in Decisions.
 */

import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { backgroundVestaEnv } from "@/lib/vesta/view-settings";
import { loadVestaPipelineFor } from "@/lib/vesta/pipeline";
import { contextsFor, draftsForContexts } from "@/lib/drafts";
import { loadStoredDrafts, saveDrafts } from "@/lib/draft-store";
import { activeLoan } from "@/lib/tasks/stages";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const CHUNK = 10;
const BUDGET_MS = 18_000;
const STALE_MS = 4 * 3600_000;

function authorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  const given = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!secret || given.length !== secret.length) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(secret));
}

export async function POST(req: Request) {
  if (!authorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const env = await backgroundVestaEnv();
  const pipe = await loadVestaPipelineFor(env);
  if (pipe.error) return NextResponse.json({ ok: false, error: pipe.error }, { status: 502 });
  const active = pipe.loans.filter(activeLoan);
  const stored = await loadStoredDrafts(env);
  if (!stored.available) return NextResponse.json({ ok: false, error: stored.why }, { status: 503 });
  const fresh = (id: string) => {
    const at = stored.loans.get(id);
    return at && Date.now() - new Date(at).getTime() < STALE_MS;
  };
  const todo = [...active.filter((l) => !stored.loans.has(l.id)), ...active.filter((l) => stored.loans.has(l.id) && !fresh(l.id))];
  const began = Date.now();
  let built = 0;
  const errors: string[] = [];
  for (let i = 0; i < todo.length && Date.now() - began < BUDGET_MS; i += CHUNK) {
    const batch = todo.slice(i, i + CHUNK);
    const { contexts, errors: errs } = await contextsFor(batch, env);
    errors.push(...errs);
    const drafts = await draftsForContexts(contexts);
    const err = await saveDrafts(env, contexts.map((c) => c.loan.id), drafts);
    if (err) return NextResponse.json({ ok: false, error: err, built }, { status: 500 });
    built += contexts.length;
  }
  return NextResponse.json({ ok: true, env, active: active.length, drafted: stored.loans.size + built, builtThisRun: built, errors: errors.slice(0, 5) });
}
