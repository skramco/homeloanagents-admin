"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import type { Loan } from "@/lib/types";
import type { LoanAging } from "@/lib/aging";
import type { ChecklistSummary } from "@/lib/tasks/engine";
import { VESTA_STAGES, type StageProgress } from "@/lib/tasks/stages";
import { useWorkspace } from "./Workspace";

export type LoanTaskRow = {
  summary: ChecklistSummary;
  stageIndex: number;
  offPath: string | null;
  /** Stages the loan has passed in Vesta with hard gates still open. */
  behind: string[];
  stageStates: StageProgress["state"][];
};

export type PipelineRow = { loan: Loan; tasks: LoanTaskRow | null; aging: LoanAging | null };

const isLead = (r: PipelineRow) => r.loan.source === "call_leads";
/** Stage-card index for a row: -1 is the Lead card (voice-agent leads not in Vesta yet). */
const LEAD_STAGE = -1;
const stageOf = (r: PipelineRow) => (isLead(r) ? LEAD_STAGE : r.aging?.stageIndex);
const ownerOf = (r: PipelineRow) => (isLead(r) ? null : r.aging?.owner ?? null);

type ViewId = "all" | "mine" | "stuck" | "late" | "us" | "closing" | "locks" | "borrower" | "leads";
const VIEWS: { id: ViewId; label: string; test: (r: PipelineRow, me: string) => boolean }[] = [
  { id: "all", label: "All active", test: (r) => isLead(r) || (r.aging?.active ?? false) },
  { id: "mine", label: "My loans", test: (r, me) => Boolean(r.aging?.active && r.aging.owner === me) },
  { id: "stuck", label: "Stuck over target", test: (r) => Boolean(r.aging?.stuck) },
  { id: "late", label: "Late hard gates", test: (r) => (r.aging?.lateHardGates ?? 0) > 0 || (r.tasks?.behind.length ?? 0) > 0 },
  { id: "us", label: "Waiting on us", test: (r) => r.aging?.waiting.who === "Us" },
  { id: "closing", label: "Closing in 10 days", test: (r) => r.aging?.closeDays !== null && r.aging?.closeDays !== undefined && r.aging.closeDays >= 0 && r.aging.closeDays <= 10 },
  { id: "locks", label: "Locks expiring in 5 days", test: (r) => r.aging?.lockDays !== null && r.aging?.lockDays !== undefined && r.aging.lockDays >= 0 && r.aging.lockDays <= 5 },
  { id: "borrower", label: "Borrower quiet 3+ days", test: (r) => r.aging?.waiting.who === "Borrower" && (r.aging.waiting.days ?? 0) >= 3 },
  { id: "leads", label: "Voice-agent leads", test: isLead },
];

type Saved = { name: string; view: ViewId; stage: number | null; q: string };
const SAVED_KEY = "hla-pipeline-views:v1";

const fmt = (iso: string | null | undefined) => (iso ? new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) : "—");
const left = (d: number | null) => (d === null ? "" : d < 0 ? `${-d} bd late` : d === 0 ? "due today" : `${d} bd left`);
const since = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/Los_Angeles" }) : null);

function statusPill(r: PipelineRow): { label: string; tone: string } {
  const a = r.aging;
  if (r.loan.source === "call_leads") return { label: "Lead", tone: "info" };
  if (!a) return { label: "—", tone: "muted" };
  if (a.offPath) return { label: a.offPath, tone: "muted" };
  if (a.lateHardGates || (r.tasks?.behind.length ?? 0)) return { label: "Hard gate late", tone: "attention" };
  if (a.stuck) return { label: "Stuck", tone: "attention" };
  if (a.waiting.who === "Us") return { label: "Waiting on us", tone: "waiting" };
  if (a.stageNear || (a.lockDays !== null && a.lockDays >= 0 && a.lockDays <= 2)) return { label: "Watch", tone: "waiting" };
  return { label: "On track", tone: "ok" };
}

export function PipelineView({ rows, trackingNote, owners }: { rows: PipelineRow[]; trackingNote: string | null; owners: string[] }) {
  const ws = useWorkspace();
  const me = ws.role;
  const params = useSearchParams();
  const [view, setView] = useState<ViewId>(() => (VIEWS.some((x) => x.id === params.get("view")) ? (params.get("view") as ViewId) : "all"));
  const [stage, setStage] = useState<number | null>(null);
  const [q, setQ] = useState("");
  const [owner, setOwner] = useState<string>("");
  const [saved, setSaved] = useState<Saved[]>([]);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(SAVED_KEY);
      if (raw) setSaved(JSON.parse(raw) as Saved[]);
    } catch {
      /* storage blocked */
    }
  }, []);
  const persist = (next: Saved[]) => {
    setSaved(next);
    try {
      window.localStorage.setItem(SAVED_KEY, JSON.stringify(next));
    } catch {
      /* storage blocked */
    }
  };

  const v = VIEWS.find((x) => x.id === view) ?? VIEWS[0];
  const base = rows.filter((r) => v.test(r, me) && (!owner || ownerOf(r) === owner));
  const needle = q.trim().toLowerCase();
  const shown = useMemo(
    () =>
      base
        .filter((r) => stage === null || stageOf(r) === stage)
        .filter((r) => !needle || [r.loan.name, r.loan.vesta, r.loan.email ?? "", r.loan.phone ?? "", r.loan.state, r.loan.program].join(" ").toLowerCase().includes(needle))
        .sort((a, b) => Number(isLead(a)) - Number(isLead(b)) || (b.aging?.urgency ?? 0) - (a.aging?.urgency ?? 0) || (a.tasks?.summary.next?.daysLeft ?? 999) - (b.tasks?.summary.next?.daysLeft ?? 999)),
    [base, stage, needle],
  );

  const leadRows = base.filter(isLead);
  const leadsWithoutRecap = leadRows.filter((r) => !r.loan.botNow.startsWith("Recap emailed")).length;
  const stageCards = VESTA_STAGES.slice(0, 8).map((s, i) => {
    const mine = base.filter((r) => r.aging?.stageIndex === i);
    const over = mine.filter((r) => r.aging?.stageOver).length;
    const near = mine.filter((r) => r.aging?.stageNear).length;
    const known = mine.filter((r) => r.aging?.stageDays !== null).length;
    return { s, i, n: mine.length, over, near, ok: Math.max(0, known - over - near), stuck: mine.filter((r) => r.aging?.stuck).length };
  });

  return (
    <div className="stack" style={{ gap: 18 }}>
      <header className="page-head">
        <h1>Pipeline</h1>
        <span className="muted">Every HomeLoanAgents loan: how long it has sat in its Vesta stage, what it is waiting on and since when, and who owns it. The most urgent sort to the top.</span>
      </header>
      {trackingNote ? <div className="banner warn">{trackingNote}</div> : null}

      <div className="btn-row" style={{ alignItems: "center" }}>
        <label htmlFor="pipeline-search" className="section-label mono" style={{ margin: 0 }}>Search</label>
        <input id="pipeline-search" className="input" style={{ flex: "1 1 260px", maxWidth: 420 }} placeholder="Borrower, loan number, email, phone" value={q} onChange={(e) => setQ(e.target.value)} />
        <label htmlFor="pipeline-owner" className="small muted">Owner</label>
        <select id="pipeline-owner" className="input" style={{ maxWidth: 180 }} value={owner} onChange={(e) => setOwner(e.target.value)}>
          <option value="">Anyone</option>
          {owners.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      </div>

      <div className="btn-row" aria-label="Views">
        {VIEWS.map((x) => (
          <button key={x.id} type="button" className="chip" aria-pressed={view === x.id} onClick={() => setView(x.id)}>
            {x.id === "mine" ? `My loans (${me})` : x.label} <strong>{rows.filter((r) => x.test(r, me)).length}</strong>
          </button>
        ))}
        {saved.map((s) => (
          <span key={s.name} className="btn-row" style={{ gap: 2 }}>
            <button type="button" className="chip" onClick={() => { setView(s.view); setStage(s.stage); setQ(s.q); }}>{s.name}</button>
            <button type="button" className="chip sm" aria-label={`Remove saved view ${s.name}`} onClick={() => persist(saved.filter((x) => x.name !== s.name))}>×</button>
          </span>
        ))}
        <button
          type="button"
          className="chip"
          onClick={() => {
            const name = `${v.label}${stage === LEAD_STAGE ? " · Lead" : stage !== null ? ` · ${VESTA_STAGES[stage].name}` : ""}${q ? ` · “${q}”` : ""}`;
            if (!saved.some((s) => s.name === name)) persist([...saved, { name, view, stage, q }]);
          }}
        >
          + Save this view
        </button>
      </div>

      <section className="stack" style={{ gap: 8 }}>
        <span className="section-label mono">Leads and Vesta stages · click to filter · bar: on time, at target, over target</span>
        <div className="stage-cards">
          <button type="button" className="stage-card" aria-pressed={stage === null} onClick={() => setStage(null)}>
            <strong>All stages</strong>
            <span>{base.length} loan{base.length === 1 ? "" : "s"}{leadRows.length ? ` · ${leadRows.length} lead${leadRows.length === 1 ? "" : "s"}` : ""}</span>
          </button>
          <button type="button" className={leadsWithoutRecap ? "stage-card lead hot" : "stage-card lead"} aria-pressed={stage === LEAD_STAGE} onClick={() => setStage(stage === LEAD_STAGE ? null : LEAD_STAGE)} title="Voice-agent callers not in Vesta yet">
            <strong>Lead</strong>
            <span>{leadRows.length} lead{leadRows.length === 1 ? "" : "s"}</span>
            <span className="small muted">Not in Vesta yet</span>
            <span className={leadsWithoutRecap ? "late-text small" : "small muted"}>{leadsWithoutRecap ? `${leadsWithoutRecap} no recap sent` : "All recaps sent"}</span>
          </button>
          {stageCards.map((c) => {
            const total = Math.max(1, c.ok + c.near + c.over);
            return (
              <button key={c.s.name} type="button" className={c.stuck ? "stage-card hot" : "stage-card"} aria-pressed={stage === c.i} onClick={() => setStage(stage === c.i ? null : c.i)}>
                <strong>{c.s.name}</strong>
                <span>{c.n} loan{c.n === 1 ? "" : "s"}</span>
                <span className="age-bar" aria-hidden="true">
                  <i className="ok" style={{ width: `${(c.ok / total) * 100}%` }} />
                  <i className="near" style={{ width: `${(c.near / total) * 100}%` }} />
                  <i className="over" style={{ width: `${(c.over / total) * 100}%` }} />
                </span>
                <span className={c.stuck ? "late-text small" : "small muted"}>{c.stuck ? `${c.stuck} stuck` : `${c.over} over target`}</span>
              </button>
            );
          })}
        </div>
      </section>

      <div className="table-box">
        <div className="table-inner">
          <div className="trow head pipe">
            <span>Borrower · loan</span><span>Stage · days</span><span>Owner</span><span>Waiting on · since</span><span>Close</span><span>Lock expires</span><span>Next deadline</span><span>Status</span>
          </div>
          {shown.map((r) => {
            const { loan: l, aging: a, tasks: x } = r;
            const s = x?.summary;
            const pill = statusPill(r);
            return (
              <Link key={l.id} href={`/loans/${l.id}`} className="trow pipe" aria-label={`Open loan file for ${l.name}`}>
                <span className="cell-col">
                  <span style={{ fontWeight: 600, fontSize: 14 }}>
                    {l.source === "call_leads" ? <span className="live-dot" title="Live voice-agent lead" /> : null}
                    {l.name}
                    <span className="state-tag">{l.state}</span>
                  </span>
                  <span className="small muted">{l.purpose} · {l.amount}</span>
                </span>
                <span className="cell-col small">
                  {x ? (
                    <span className="segs" title={x.behind.length ? `Passed with hard gates open: ${x.behind.join(", ")}` : undefined}>
                      {x.stageStates.map((st, i) => (
                        <span key={i} className={st === "done" ? "seg done" : st === "current" ? "seg current" : st === "behind" ? "seg behind" : "seg"} />
                      ))}
                    </span>
                  ) : null}
                  <span style={{ fontWeight: 600 }}>{a?.stageName ?? (l.source === "call_leads" ? "Lead" : "—")}</span>
                  {a && a.stageDays !== null ? (
                    <span className={a.stageOver ? "late-text" : a.stageNear ? "risk-text" : "muted"} style={{ fontWeight: a.stageOver || a.stageNear ? 700 : 400 }}>
                      {a.estimated ? "≥ " : ""}{a.stageDays} of {a.stageTarget ?? "?"} bd
                    </span>
                  ) : a?.active ? <span className="muted">Days not tracked yet</span> : null}
                </span>
                <span className="small">{a ? <>{a.owner}{a.ownerAssigned ? null : <span className="muted"> (default)</span>}</> : "—"}</span>
                <span className="cell-col small">
                  {a && a.active ? (
                    <>
                      <span>{a.waiting.who === "Nothing" ? <span className="muted">Nothing waiting</span> : <><strong>{a.waiting.who}</strong>: {a.waiting.what.length > 60 ? `${a.waiting.what.slice(0, 60)}…` : a.waiting.what}</>}</span>
                      {a.waiting.since ? <span className={a.waiting.over ? "late-text" : "muted"} style={{ fontWeight: a.waiting.over ? 700 : 400 }}>since {since(a.waiting.since)} · {a.waiting.days} bd</span> : null}
                    </>
                  ) : <span className="muted">{a?.offPath ?? (l.source === "call_leads" ? l.waiting : "—")}</span>}
                </span>
                <span className="small">{a?.closing ? <>{fmt(a.closing)}{a.closeDays !== null && a.closeDays >= 0 && a.closeDays <= 5 ? <span className="risk-text"> · {a.closeDays} bd</span> : null}</> : <span className="muted">—</span>}</span>
                <span className="small">{a?.lockExpires ? <span className={a.lockDays !== null && a.lockDays <= 2 ? "late-text" : a.lockDays !== null && a.lockDays <= 5 ? "risk-text" : ""} style={{ fontWeight: a.lockDays !== null && a.lockDays <= 5 ? 700 : 400 }}>{fmt(a.lockExpires)}</span> : <span className="muted">Not locked</span>}</span>
                <span className="cell-col small">
                  {s?.next ? (
                    <>
                      <span>{s.next.hardGate ? <span className="gate">Hard gate</span> : null}{s.next.task.length > 50 ? `${s.next.task.slice(0, 50)}…` : s.next.task}</span>
                      <span style={{ fontWeight: 700, color: (s.next.daysLeft ?? 9) < 0 ? "#A3261B" : (s.next.daysLeft ?? 9) <= 2 ? "#7A4A00" : "var(--ink-700)" }}>{left(s.next.daysLeft)} · {fmt(s.next.dueDate)}</span>
                    </>
                  ) : <span className="muted">{l.source === "vesta" ? "No dated task yet" : "Not in Vesta yet"}</span>}
                </span>
                <span className="cell-col small">
                  <span className={`pill ${pill.tone}`}>{pill.label}</span>
                  {s?.needsHuman ? <span className="muted">{s.needsHuman} need a person</span> : null}
                </span>
              </Link>
            );
          })}
          {shown.length === 0 ? <div style={{ padding: "24px 16px" }} className="muted">No loans match this view.</div> : null}
        </div>
      </div>
      <span className="small muted">Showing {shown.length} of {base.length} in this view. Voice-agent leads list below the loans, newest first; <Link href="/leads">archive or delete leads</Link>. Days are business days. Dates are internal targets computed from Vesta, never promises to the borrower.</span>
    </div>
  );
}
