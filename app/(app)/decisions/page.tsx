import Link from "next/link";
import { cookies } from "next/headers";
import { DecisionList } from "@/components/DecisionList";
import { loadHidden } from "@/lib/archive";
import { isMine, KIND_LABEL, loadDecisions, type DecisionKind } from "@/lib/decisions";
import { SESSION_COOKIE, verifySessionValue } from "@/lib/session";
import { BatchReview } from "@/components/BatchReview";
import { PlanQueue, type PlanView } from "@/components/tasks/PlanQueue";
import { loadLoans } from "@/lib/data";
import { sendInfo } from "@/lib/send";
import { canApprove, loadPlans, type BotPlan } from "@/lib/tasks/plans";
import { BOT_BY_ID, TEMPLATE_BY_ID } from "@/lib/tasks/map";
import { levelOf, loadLadder, msgKey, planKey } from "@/lib/autonomy";

/**
 * Decisions: every message, bot plan, sign-off, fact, escalation and stuck loan that needs a
 * person, in one list with an owner and an age. Oldest past SLA first.
 */
const KINDS: DecisionKind[] = ["question", "batch", "plan", "signoff", "fact", "person", "escalation", "stuck", "failed_send"];

export default async function DecisionsPage({ searchParams }: { searchParams: Promise<{ kind?: string; who?: string; type?: string }> }) {
  const sp = await searchParams;
  const session = await verifySessionValue((await cookies()).get(SESSION_COOKIE)?.value);
  const me = session?.name ?? "Mark";
  const who = sp.who === "mine" ? "mine" : "everyone";
  const kind = KINDS.find((k) => k === sp.kind) ?? null;
  const [d, { loans }, ladder, hidden] = await Promise.all([loadDecisions(), loadLoans(), loadLadder(), loadHidden("question")]);
  const loanNames = Object.fromEntries(loans.map((l) => [l.id, l.name]));
  const batchType = kind === "batch" && sp.type ? sp.type : null;
  let plansView: { open: PlanView[]; recent: PlanView[] } | null = null;
  if (kind === "plan") {
    const done = await loadPlans({ open: false, limit: 30 }).catch(() => ({ available: false, plans: [] as BotPlan[] }));
    const view = (p: BotPlan): PlanView => ({
      ...p,
      loanName: loanNames[p.loan_ref] ?? p.loan_ref,
      task: TEMPLATE_BY_ID.get(p.template_id)?.task ?? "",
      botName: BOT_BY_ID.get(p.bot)?.name ?? p.bot,
      canApprove: Boolean(session && canApprove(session.name, p)),
      batchOk: levelOf(ladder, planKey(p.bot, p.template_id)) === "batch",
    });
    plansView = { open: d.plans.map(view), recent: done.plans.map(view) };
  }
  const scoped = who === "mine" ? d.items.filter((i) => isMine(i, me)) : d.items;
  const shown = kind ? scoped.filter((i) => i.kind === kind) : scoped;
  const href = (o: { kind?: string | null; who?: string }) => {
    const p = new URLSearchParams();
    const k = o.kind === undefined ? kind : o.kind;
    const w = o.who ?? who;
    if (k) p.set("kind", k);
    if (w === "mine") p.set("who", "mine");
    const s = p.toString();
    return `/decisions${s ? `?${s}` : ""}`;
  };
  return (
    <div className="stack" style={{ gap: 18 }}>
      <header className="page-head">
        <h1>Decisions</h1>
        <span className="muted">Everything waiting on a person, in one list. Items past the {d.slaHours}-hour SLA sort to the top, then hard gates, then the oldest.</span>
      </header>
      {d.problems.length ? <div className="banner warn">{d.problems.join(" · ")}</div> : null}
      <div className="btn-row" aria-label="Whose work">
        <Link href={href({ who: "everyone" })} className="chip" aria-pressed={who === "everyone"}>Everyone</Link>
        <Link href={href({ who: "mine" })} className="chip" aria-pressed={who === "mine"}>Mine ({me})</Link>
      </div>
      <div className="btn-row" aria-label="Kinds">
        <Link href={href({ kind: null })} className="chip" aria-pressed={!kind}>All <strong>{scoped.length}</strong></Link>
        {KINDS.map((k) => {
          const n = scoped.filter((i) => i.kind === k).length;
          return n ? <Link key={k} href={href({ kind: k })} className="chip" aria-pressed={kind === k}>{KIND_LABEL[k]} <strong>{n}</strong></Link> : null;
        })}
      </div>
      {batchType ? (
        <BatchReview type={batchType} drafts={d.drafts.outbound.filter((x) => x.taskType === batchType)} loanNames={loanNames} sendEnabled={sendInfo().enabled} allowed={levelOf(ladder, msgKey(batchType)) === "batch"} policyNote={`${batchType} is on one-by-one review. Mark can move it to batch review on Bots, Console, once its score qualifies.`} />
      ) : null}
      {plansView ? <PlanQueue open={plansView.open} recent={plansView.recent} /> : null}
      {plansView || batchType ? null : <section className="card" style={{ gap: 4 }}>
        <span className="section-label">{kind ? KIND_LABEL[kind] : "Everything"} · {shown.length}</span>
        {shown.length === 0 ? <span className="muted small">Nothing waiting here.</span> : null}
        <DecisionList items={shown} questions={d.drafts.questions.filter((q) => shown.some((i) => i.id === `draft:${q.id}`))} archivable={hidden.available} />
      </section>}
    </div>
  );
}
