import Link from "next/link";
import { loadLoans } from "@/lib/data";
import { dueText, STATUS_LABEL, type ComputedTask } from "@/lib/tasks/engine";
import { BOTS, ROLE_LABEL } from "@/lib/tasks/map";
import { ROLE_PEOPLE } from "@/lib/tasks/people";
import { openItems, pipelineChecklists, type QueueItem } from "@/lib/tasks/service";
import { ageText } from "@/lib/aging";

/**
 * Every open task across HomeLoanAgents loans: who needs to act, what's late, which follow-ups
 * are due, and each bot's queue. Built from the pipeline plus what's saved; open a loan for
 * the full checklist.
 */

type TabId = "people" | "late" | "nudges" | "bots";
const TABS: { id: TabId; label: string }[] = [
  { id: "people", label: "Needs a person" },
  { id: "late", label: "Late and at risk" },
  { id: "nudges", label: "Follow-ups" },
  { id: "bots", label: "By bot" },
];

const byUrgency = (a: QueueItem, b: QueueItem) =>
  Number(b.x.late) - Number(a.x.late) || Number(b.x.t.hard_gate) - Number(a.x.t.hard_gate) || (a.x.dueDate ?? "9999").localeCompare(b.x.dueDate ?? "9999");

/** The role that has to act on a task that needs a person. */
function roleFor(x: ComputedTask): string {
  if (x.nudge?.escalate) return "mlo";
  if (x.confirm.length) return "processor";
  const r = (x.t.human_role ?? "").split("_or_")[0];
  return r || "processor";
}

export default async function TasksPage({ searchParams }: { searchParams: Promise<{ tab?: string; role?: string; bot?: string; all?: string }> }) {
  const sp = await searchParams;
  const cap = (n: number) => (sp.all === "1" ? Infinity : n);
  const tab = (TABS.find((t) => t.id === sp.tab)?.id ?? "people") as TabId;
  const { loans } = await loadLoans();
  const { byLoan, db } = await pipelineChecklists(loans);
  const items = openItems(loans, byLoan);

  const people = items.filter((i) => i.x.status === "needs_human" || i.x.nudge?.escalate).sort(byUrgency);
  const late = items.filter((i) => i.x.late || i.x.atRisk).sort(byUrgency);
  const nudges = items.filter((i) => i.x.nudge).sort((a, b) => Number(b.x.nudge!.escalate) - Number(a.x.nudge!.escalate) || byUrgency(a, b));
  const lateGates = late.filter((i) => i.x.late && i.x.t.hard_gate).length;

  const counts: Record<TabId, number> = { people: people.length, late: late.length, nudges: nudges.filter((n) => n.x.nudge!.dueNow).length, bots: items.filter((i) => i.x.status === "ready").length };

  return (
    <div className="stack" style={{ gap: 20 }}>
      <header className="page-head">
        <h1>Tasks</h1>
        <span className="muted">Every open task on every loan, from the HomeLoanAgents task map. Hard gates first, then by due date. Dates are targets, never promises to borrowers.</span>
      </header>
      {!db.ok ? <div className="banner warn">Showing live calculations only: {db.why} Sign-offs and follow-ups can&apos;t be saved yet.</div> : null}
      <div className="grid-auto">
        <Link href="/tasks?tab=late" className="kpi"><span className="kpi-label">Late hard gates</span><span className="kpi-value" style={{ color: lateGates ? "#A3261B" : "var(--emerald-800)" }}>{lateGates}</span><span className="small muted">Regulatory or agency deadlines missed</span></Link>
        <Link href="/tasks?tab=people" className="kpi"><span className="kpi-label">Needs a person</span><span className="kpi-value" style={{ color: people.length ? "#7A4A00" : undefined }}>{people.length}</span><span className="small muted">Sign-offs, facts to confirm, escalations</span></Link>
        <Link href="/tasks?tab=nudges" className="kpi"><span className="kpi-label">Follow-ups due</span><span className="kpi-value">{counts.nudges}</span><span className="small muted">Borrower asks ride in the daily update</span></Link>
        <Link href="/tasks?tab=bots" className="kpi"><span className="kpi-label">Ready for a bot</span><span className="kpi-value">{counts.bots}</span><span className="small muted">Unblocked and waiting on its bot</span></Link>
      </div>
      <div role="tablist" className="tabs">
        {TABS.map((t) => (
          <Link key={t.id} href={`/tasks?tab=${t.id}`} role="tab" aria-selected={tab === t.id} className="tab" style={{ textDecoration: "none" }}>
            {t.label} <span className="muted">({counts[t.id]})</span>
          </Link>
        ))}
        <Link href="/tasks/map" className="tab" style={{ textDecoration: "none", marginLeft: "auto" }}>Task map and settings</Link>
      </div>

      {tab === "people" ? (
        Object.keys(ROLE_PEOPLE).map((role) => {
          const mine = people.filter((i) => roleFor(i.x) === role);
          if (!mine.length) return null;
          return (
            <section key={role} className="card" style={{ gap: 0 }}>
              <span className="section-label">{ROLE_LABEL[role] ?? role} · {(ROLE_PEOPLE[role] ?? []).join(", ")} · {mine.length}</span>
              {mine.slice(0, cap(60)).map((i) => <Row key={`${i.loan.id}-${i.x.t.id}`} i={i} />)}
              <More shown={Math.min(mine.length, cap(60))} total={mine.length} href={`/tasks?tab=people&all=1`} />
            </section>
          );
        })
      ) : null}
      {tab === "people" && !people.length ? <Empty text="Nobody needs to act right now." /> : null}

      {tab === "late" ? (
        <section className="card" style={{ gap: 0 }}>
          {late.slice(0, cap(150)).map((i) => <Row key={`${i.loan.id}-${i.x.t.id}`} i={i} />)}
          <More shown={Math.min(late.length, cap(150))} total={late.length} href="/tasks?tab=late&all=1" />
          {!late.length ? <span className="muted">Nothing late or at risk.</span> : null}
        </section>
      ) : null}

      {tab === "nudges" ? (
        <>
          <div className="banner">Borrower follow-ups go out in the borrower&apos;s one daily update (at most 3 asks a day) once a person approves it in the Inbox. Agents, spouses and donors are followed up by the task&apos;s owner. After the set number of follow-ups, or when a hard gate is at risk, the task goes to the MLO.</div>
          <section className="card" style={{ gap: 0 }}>
            {nudges.slice(0, cap(150)).map((i) => <Row key={`${i.loan.id}-${i.x.t.id}`} i={i} nudge />)}
            <More shown={Math.min(nudges.length, cap(150))} total={nudges.length} href="/tasks?tab=nudges&all=1" />
            {!nudges.length ? <span className="muted">No follow-ups waiting.</span> : null}
          </section>
        </>
      ) : null}

      {tab === "bots" ? (
        BOTS.map((b) => {
          const mine = items.filter((i) => i.x.t.owner_bot === b.id && !["blocked", "not_started"].includes(i.x.status)).sort(byUrgency);
          return (
            <details key={b.id} className="card" open={sp.bot === b.id}>
              <summary style={{ cursor: "pointer" }}>
                <span className="ai-tag">{b.name}</span> <span className="small muted">{mine.length} open · {mine.filter((i) => i.x.late).length} late · supervised by {b.human_supervisor}</span>
              </summary>
              <div style={{ marginTop: 8 }}>
                {mine.slice(0, cap(60)).map((i) => <Row key={`${i.loan.id}-${i.x.t.id}`} i={i} />)}
                <More shown={Math.min(mine.length, cap(60))} total={mine.length} href={`/tasks?tab=bots&bot=${b.id}&all=1`} />
                {!mine.length ? <span className="small muted">Nothing for this bot right now.</span> : null}
              </div>
            </details>
          );
        })
      ) : null}
    </div>
  );
}

function More({ shown, total, href }: { shown: number; total: number; href: string }) {
  if (shown >= total) return null;
  return <span className="small muted" style={{ padding: "8px 0" }}>Showing {shown} of {total}. <Link href={href}>Show all {total}</Link></span>;
}

function Empty({ text }: { text: string }) {
  return <section className="card"><span className="muted">{text}</span></section>;
}

function Row({ i, nudge }: { i: QueueItem; nudge?: boolean }) {
  const x = i.x;
  return (
    <Link href={`/loans/${i.loan.id}#task-${x.t.id}`} className="queue-row">
      <span className="cell-col">
        <strong>{i.loan.name}</strong>
        <span className="small muted">{i.loan.state} · {i.loan.vestaStage ?? i.loan.vesta}</span>
      </span>
      <span className="cell-col">
        <span><span className="mono task-id">{x.t.id}</span>{x.t.hard_gate ? <span className="gate">Hard gate</span> : null}{x.t.task}</span>
        <span className="small muted">{nudge && x.nudge ? `${x.nudge.who} · ${x.nudge.count} follow-up${x.nudge.count === 1 ? "" : "s"} sent${x.nudge.escalate ? ` · escalated: ${x.nudge.why}` : x.nudge.dueNow ? " · due now" : ""}` : x.note ?? STATUS_LABEL[x.status]}{x.row.status_since ? ` · ${STATUS_LABEL[x.status].toLowerCase()} for ${ageText(x.row.status_since)}` : ""}</span>
      </span>
      <span className={`small ${x.late ? "late-text" : x.atRisk ? "risk-text" : ""}`} style={{ fontWeight: 600 }}>{dueText(x)}</span>
      <span><span className="ai-tag">{x.t.owner_bot_name}</span></span>
    </Link>
  );
}
