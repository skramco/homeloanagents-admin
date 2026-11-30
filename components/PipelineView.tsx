"use client";

import Link from "next/link";
import { useState } from "react";
import type { Loan } from "@/lib/types";
import { HEALTH_LABEL } from "@/lib/loan-view";
import type { ChecklistSummary } from "@/lib/tasks/engine";
import { VESTA_STAGES, type StageProgress } from "@/lib/tasks/stages";

export type LoanTaskRow = {
  summary: ChecklistSummary;
  stageIndex: number;
  offPath: string | null;
  /** Stages the loan has passed in Vesta with hard gates still open. */
  behind: string[];
  stageStates: StageProgress["state"][];
};

type Filter = { kind: "all" } | { kind: "stage"; stage: number } | { kind: "late" } | { kind: "people" } | { kind: "week" };

const fmt = (iso: string | null | undefined) => (iso ? new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) : "");
const left = (d: number | null) => (d === null ? "" : d < 0 ? `${-d} bd late` : d === 0 ? "due today" : `${d} bd left`);

export function PipelineView({ loans, tasks, reviewedCount }: { loans: Loan[]; tasks: Record<string, LoanTaskRow>; reviewedCount?: number | null }) {
  const [filter, setFilter] = useState<Filter>({ kind: "all" });
  void reviewedCount;
  const t = (l: Loan) => tasks[l.id];

  const lateGateLoans = loans.filter((l) => (t(l)?.summary.lateHardGates ?? 0) > 0 || (t(l)?.behind.length ?? 0) > 0).length;
  const peopleLoans = loans.filter((l) => (t(l)?.summary.needsHuman ?? 0) > 0).length;
  const weekLoans = loans.filter((l) => { const n = t(l)?.summary.next; return n && n.daysLeft !== null && n.daysLeft <= 2; }).length;

  const rows = loans
    .filter((l) => {
      const x = t(l);
      if (filter.kind === "late") return (x?.summary.lateHardGates ?? 0) > 0 || (x?.behind.length ?? 0) > 0;
      if (filter.kind === "people") return (x?.summary.needsHuman ?? 0) > 0;
      if (filter.kind === "week") return Boolean(x?.summary.next && x.summary.next.daysLeft !== null && x.summary.next.daysLeft <= 2);
      if (filter.kind === "stage") return x ? x.stageIndex === filter.stage : false;
      return true;
    })
    .sort((a, b) => (t(b)?.summary.lateHardGates ?? 0) - (t(a)?.summary.lateHardGates ?? 0) || (t(a)?.summary.next?.daysLeft ?? 999) - (t(b)?.summary.next?.daysLeft ?? 999));

  const kpis = [
    { label: "Loans with late hard gates", value: lateGateLoans, sub: "Regulatory or agency deadline missed, or a stage passed with a gate open", color: "#A3261B", f: { kind: "late" } as Filter },
    { label: "Loans waiting on a person", value: peopleLoans, sub: "Sign-off, a fact to confirm or an escalation", color: "#7A4A00", f: { kind: "people" } as Filter },
    { label: "Next deadline within 2 business days", value: weekLoans, sub: "Click to show them", color: "#7A4A00", f: { kind: "week" } as Filter },
  ];

  return (
    <div className="stack" style={{ gap: 20 }}>
      <header className="page-head">
        <h1>Loans</h1>
        <span className="muted">Every HomeLoanAgents file: where it is in Vesta, its next deadline and how much time is left. Late hard gates sort to the top.</span>
      </header>

      <div className="grid-auto">
        {kpis.map((k) => (
          <button key={k.label} type="button" className="kpi" onClick={() => setFilter(k.f)} aria-pressed={filter.kind === k.f.kind}>
            <span className="kpi-label">{k.label}</span>
            <span className="kpi-value" style={{ color: k.value ? k.color : "var(--emerald-800)" }}>{k.value}</span>
            <span className="small muted">{k.sub}</span>
          </button>
        ))}
      </div>

      <div className="card">
        <span className="section-label mono">Vesta stages · click to filter</span>
        <div className="btn-row">
          <button type="button" className="chip" aria-pressed={filter.kind === "all"} onClick={() => setFilter({ kind: "all" })}>All <strong>{loans.length}</strong></button>
          {VESTA_STAGES.map((s, i) => (
            <button key={s.name} type="button" className="chip" aria-pressed={filter.kind === "stage" && filter.stage === i} onClick={() => setFilter({ kind: "stage", stage: i })}>
              {s.name} <strong>{loans.filter((l) => t(l)?.stageIndex === i).length}</strong>
            </button>
          ))}
          {filter.kind !== "all" && filter.kind !== "stage" ? <button type="button" className="chip" onClick={() => setFilter({ kind: "all" })}>Clear filter</button> : null}
        </div>
      </div>

      <div className="table-box">
        <div className="table-inner">
          <div className="trow head">
            <span>Borrower · loan</span><span>Vesta stage</span><span>Next deadline</span><span>Tasks</span><span>Next regulatory date</span><span>Health</span>
          </div>
          {rows.map((l) => {
            const x = t(l);
            const s = x?.summary;
            return (
              <Link key={l.id} href={`/loans/${l.id}`} className="trow" aria-label={`Open loan file for ${l.name}`}>
                <span className="cell-col">
                  <span style={{ fontWeight: 600, fontSize: 14 }}>
                    {l.source === "call_leads" ? <span className="live-dot" title="Live voice-agent lead" /> : null}
                    {l.name}
                    <span className="state-tag">{l.state}</span>
                  </span>
                  <span className="small muted">{l.purpose} · {l.amount} · {l.program}</span>
                </span>
                <span className="cell-col" style={{ gap: 6 }}>
                  {x ? (
                    <span className="segs" title={x.behind.length ? `Passed with hard gates open: ${x.behind.join(", ")}` : undefined}>
                      {x.stageStates.map((st, i) => (
                        <span key={i} className={st === "done" ? "seg done" : st === "current" ? "seg current" : st === "behind" ? "seg behind" : "seg"} />
                      ))}
                    </span>
                  ) : null}
                  <span className="small" style={{ fontWeight: 600 }}>
                    {x?.offPath ?? l.vestaStage ?? (l.source === "call_leads" ? "Lead" : "—")}
                    {s?.currentPhase ? <span className="muted" style={{ fontWeight: 400 }}> · tasks: {s.currentPhase}</span> : null}
                  </span>
                </span>
                <span className="cell-col small">
                  {s?.next ? (
                    <>
                      <span><span className="mono task-id">{s.next.id}</span>{s.next.hardGate ? <span className="gate">Hard gate</span> : null}{s.next.task.length > 70 ? `${s.next.task.slice(0, 70)}…` : s.next.task}</span>
                      <span style={{ fontWeight: 700, color: (s.next.daysLeft ?? 9) < 0 ? "#A3261B" : (s.next.daysLeft ?? 9) <= 2 ? "#7A4A00" : "var(--ink-700)" }}>{left(s.next.daysLeft)} · {fmt(s.next.dueDate)}</span>
                    </>
                  ) : <span className="muted">{l.source === "vesta" ? "No dated task yet" : "Not in Vesta yet"}</span>}
                </span>
                <span className="cell-col small">
                  {s ? (
                    <>
                      <span><strong>{s.done}</strong> of {s.total} done</span>
                      {s.lateHardGates ? <span style={{ color: "#A3261B", fontWeight: 700 }}>{s.lateHardGates} late hard gate{s.lateHardGates === 1 ? "" : "s"}</span> : s.late ? <span style={{ color: "#7A4A00" }}>{s.late} late</span> : null}
                      {x?.behind.length ? <span style={{ color: "#A3261B" }}>Gates open in {x.behind.join(", ")}</span> : null}
                      {s.needsHuman ? <span className="muted">{s.needsHuman} need a person</span> : null}
                    </>
                  ) : <span className="muted">—</span>}
                </span>
                <span className="cell-col small">
                  {s?.nextRegulatory ? <><span>{s.nextRegulatory.label}</span><strong>{fmt(s.nextRegulatory.date)}</strong></> : <span className="muted">—</span>}
                </span>
                <span><span className={`pill ${l.health}`}>{HEALTH_LABEL[l.health]}</span></span>
              </Link>
            );
          })}
          {rows.length === 0 ? <div style={{ padding: "24px 16px" }} className="muted">No files match this filter.</div> : null}
        </div>
      </div>
      <span className="small muted">Dates are internal targets computed from Vesta, never promises to the borrower. Open a loan to see every task.</span>
    </div>
  );
}
