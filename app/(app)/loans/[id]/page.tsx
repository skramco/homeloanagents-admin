import { notFound } from "next/navigation";
import { LoanFile } from "@/components/LoanFile";
import { loadLoan } from "@/lib/data";
import { loadVestaLoanDetail } from "@/lib/vesta/loan";
import { loadLoanTimeline } from "@/lib/timeline";
import { loanTasksProps } from "@/lib/tasks/view";
import { currentVestaEnv } from "@/lib/vesta/config";
import { cookies } from "next/headers";
import { SESSION_COOKIE, verifySessionValue } from "@/lib/session";
import { loanAging } from "@/lib/aging";
import { loadStageHistory, loadTracking } from "@/lib/tracking";
import { loadTargets } from "@/lib/tasks/targets";
import { ROLES } from "@/lib/sample-data";
import { after } from "next/server";
import { saveCachedDetail } from "@/lib/vesta/loan-cache";
import { currentStageName, stageMoveOptions } from "@/lib/tasks/stage-move";
import { readWorkData } from "@/lib/vesta/work";
import { vestaLoanUrl } from "@/lib/tasks/vesta-actions";
import { loadWelcome } from "@/lib/welcome-state";
import { rowFor, sentStates } from "@/lib/welcome-run";
import { loadStoredDrafts, saveDrafts } from "@/lib/draft-store";
import { draftsForContexts, openConditions, polishDrafts, type Draft } from "@/lib/drafts";
import type { Loan } from "@/lib/types";
import { reviewedIds } from "@/lib/reviews";
import { sendInfo } from "@/lib/send";

/** Today's drafted messages for this loan that nobody has approved or rejected yet. */
async function waitingDrafts(env: Awaited<ReturnType<typeof currentVestaEnv>>, loan: Loan, raw: Record<string, unknown> | null | undefined, rawConditions: unknown[] | null | undefined): Promise<Draft[]> {
  const loanRef = loan.id;
  const stored = await loadStoredDrafts(env, [loanRef]);
  let mine = stored.drafts.filter((d) => d.loanId === loanRef);
  // Not drafted yet today (a brand-new application, say): draft it now from the live loan and save it.
  if (stored.available && !stored.loans.has(loanRef) && raw) {
    mine = await draftsForContexts([{ loan, vLoan: raw, conditions: openConditions(rawConditions ?? []) }], env);
    await saveDrafts(env, [loanRef], mine);
  }
  if (!mine.length) return [];
  const done = await reviewedIds(mine.map((d) => d.id));
  if (!done) return [];
  return polishDrafts(mine.filter((d) => !done.has(d.id)));
}

export default async function LoanPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const loan = await loadLoan(id);
  if (!loan) notFound();
  const vestaId = loan.source === "vesta" ? loan.id.replace(/^v-/, "") : null;
  const timeline = await loadLoanTimeline(loan.id, vestaId).catch((e: Error) => ({ available: false, problem: e.message, items: [], lastSent: {}, lastVestaEvent: null }));
  if (!vestaId) return <LoanFile loan={loan} timeline={timeline} />;

  const [{ raw, rawConditions, ...vesta }, env, session, targets] = await Promise.all([loadVestaLoanDetail(vestaId), currentVestaEnv(), verifySessionValue((await cookies()).get(SESSION_COOKIE)?.value), loadTargets()]);
  // The loan page reads Vesta live anyway: keep the saved copy current so the drafter and sweep see it.
  if (raw && rawConditions) after(() => saveCachedDetail(env, vestaId, raw, rawConditions, loan.vestaUpdatedAt ?? null));
  const [tracking, history, welcome, sent, drafts] = await Promise.all([
    loadTracking(env),
    loadStageHistory(env, vestaId),
    loadWelcome(env, [vestaId]).catch(() => new Map()),
    sentStates([loan.id]).catch(() => new Map()),
    waitingDrafts(env, loan, raw as Record<string, unknown> | null, rawConditions).catch(() => [] as Draft[]),
  ]);
  // The pricing task (SU-09) opens the welcome sequence's pricing card for this loan.
  const pricing = raw ? rowFor(loan, raw as Record<string, unknown>, welcome.get(vestaId.toLowerCase()) ?? {}, sent) : null;
  const tasks = await loanTasksProps(loan, raw ?? null, env, session?.name ?? "admin").catch((e: Error) => {
    console.error("loan tasks:", e);
    return null;
  });
  // Real conditions from Vesta replace the empty list on the pipeline row.
  // The full loan fills header fields the pipeline view may not carry.
  const h = vesta.headline;
  const gap = (v: string) => !v || v === "Not set" || v === "—" || v === "Not locked" || v.startsWith("Loan #") || v === "Unnamed borrower";
  const liveStage = currentStageName(raw ?? null, loan.vestaStage);
  const merged = {
    ...loan,
    vestaStage: liveStage,
    name: gap(loan.name) && h.name ? h.name : loan.name,
    state: gap(loan.state) && h.state ? h.state : loan.state,
    purpose: gap(loan.purpose) && h.purpose ? h.purpose : loan.purpose,
    amount: gap(loan.amount) && h.amount ? h.amount : loan.amount,
    program: gap(loan.program) && h.program ? h.program : loan.program,
    lock: gap(loan.lock) && h.lock ? h.lock : loan.lock,
    closing: !loan.closing && h.closing ? h.closing : loan.closing,
    conditions: vesta.conditions.map(({ text, owner, status }) => ({ text, owner, status })),
  };
  const aging = loanAging({ ...loan, vestaStage: liveStage }, tasks ? { summary: tasks.summary, tasks: tasks.tasks, facts: tasks.facts } : undefined, tracking.byVestaId.get(vestaId.toLowerCase()), targets);
  return (
    <LoanFile
      loan={merged}
      vesta={vesta}
      timeline={timeline}
      tasks={tasks}
      work={raw ? { data: readWorkData(vestaId, raw as Record<string, unknown>), stageName: liveStage, stageOptions: stageMoveOptions(raw as Record<string, unknown>, liveStage), env, vestaUrl: vestaLoanUrl(env, vestaId) } : null}
      pricing={pricing}
      aging={aging}
      history={history}
      owners={ROLES}
      trackingNote={tracking.available ? null : tracking.why}
      drafts={drafts}
      send={sendInfo()}
    />
  );
}
