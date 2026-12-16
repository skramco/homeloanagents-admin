"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { Loan } from "@/lib/types";
import { STAGE_SOURCES, STAGES } from "@/lib/sample-data";
import type { LoanAging } from "@/lib/aging";
import { VESTA_STAGES } from "@/lib/tasks/stages";
import { setOwnerAction } from "@/app/(app)/loan-actions";
import { changeArchive } from "@/app/(app)/archive-actions";
import { HEALTH_LABEL } from "@/lib/loan-view";
import type { LoanTimeline } from "@/lib/timeline";
import { Timeline } from "./LoanTimeline";
import { VestaDetails } from "./VestaDetails";
import type { VestaLoanDetail } from "@/lib/vesta/loan";
import type { LoanTasksProps } from "./tasks/LoanTasks";
import type { Draft } from "@/lib/drafts";
import type { SendInfo } from "./DraftQueue";
import type { WorkLoanProps } from "./WorkLoan";
import { LoanWorkbench } from "./LoanWorkbench";
import { ConditionsPanel } from "./ConditionsPanel";
import type { WelcomeRow } from "@/lib/welcome-run";

type Tab = "work" | "timeline" | "overview" | "vesta";
const TABS: { id: Tab; label: string }[] = [
  { id: "work", label: "Tasks" },
  { id: "overview", label: "Conditions" },
  { id: "timeline", label: "Messages & history" },
  { id: "vesta", label: "Vesta details" },
];

type StageEntry = { stage: string; enteredAt: string; estimated: boolean; leftAt: string | null };

const day = (iso: string | null | undefined) => (iso ? new Date(iso.length === 10 ? `${iso}T12:00:00Z` : iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/Los_Angeles" }) : "");

/** One sentence: where the loan is, how long it has been there, what it waits on, the next deadline and the owner. */
function statusLine(a: LoanAging, next: LoanTasksProps["summary"]["next"] | undefined): string {
  if (a.offPath) return `${a.offPath} in Vesta.`;
  const parts: string[] = [];
  parts.push(a.stageDays !== null ? `In ${a.stageName} ${a.estimated ? "at least " : ""}${a.stageDays} business day${a.stageDays === 1 ? "" : "s"}${a.stageTarget ? ` (target ${a.stageTarget})` : ""}.` : `In ${a.stageName ?? "an unknown stage"}.`);
  if (a.waiting.who !== "Nothing") parts.push(`Waiting on ${a.waiting.who === "Us" ? "us" : a.waiting.who === "UFF underwriting" ? "UFF underwriting" : `the ${a.waiting.who.toLowerCase()}`}${a.waiting.who === "UFF underwriting" ? "" : ` for ${a.waiting.what.charAt(0).toLowerCase()}${a.waiting.what.slice(1)}`}${a.waiting.since ? ` since ${day(a.waiting.since)}` : ""}.`);
  else parts.push("Nothing is waiting on anyone right now.");
  if (next) parts.push(`Next deadline: ${next.task.charAt(0).toLowerCase()}${next.task.slice(1)} by ${day(next.dueDate)}.`);
  if (a.lockDays !== null && a.lockDays >= 0 && a.lockDays <= 5) parts.push(`Lock expires ${day(a.lockExpires)}.`);
  parts.push(`Owner: ${a.owner}${a.ownerAssigned ? "" : " (default)"}.`);
  return parts.join(" ");
}

/** Archives a voice-agent lead: it leaves the pipeline and inbox matching. */
function ArchiveLead({ l }: { l: Loan }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <span className="btn-row" style={{ alignItems: "center", gap: 6 }}>
      <button
        type="button"
        className="btn"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await changeArchive("lead", "archive", [{ id: l.id.replace(/^call-/, ""), label: l.name }]);
            if (r.ok) router.push("/loans");
            else setMsg(r.error);
          })
        }
      >
        Archive this lead
      </button>
      {msg ? <span className="small late-text">{msg}</span> : null}
    </span>
  );
}

function OwnerPicker({ loanId, a, owners }: { loanId: string; a: LoanAging; owners: string[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <span className="btn-row" style={{ alignItems: "center", gap: 6 }}>
      <label htmlFor="loan-owner" className="small muted">Owner</label>
      <select
        id="loan-owner"
        className="input"
        style={{ maxWidth: 170, minHeight: 36 }}
        disabled={pending}
        value={a.ownerAssigned ? a.owner : ""}
        onChange={(e) => {
          const v = e.target.value;
          start(async () => {
            const r = await setOwnerAction(loanId, v);
            setMsg(r.ok ? null : r.error);
            if (r.ok) router.refresh();
          });
        }}
      >
        <option value="">Default ({a.ownerAssigned ? "by stage" : a.owner})</option>
        {owners.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
      {msg ? <span className="small late-text">{msg}</span> : null}
    </span>
  );
}

export function LoanFile({ loan: l, vesta, timeline, tasks, work, pricing, aging, history, owners, trackingNote, drafts, send }: { loan: Loan; vesta?: VestaLoanDetail | null; timeline: LoanTimeline; tasks?: LoanTasksProps | null; work?: WorkLoanProps | null; pricing?: WelcomeRow | null; aging?: LoanAging | null; history?: StageEntry[]; owners?: string[]; trackingNote?: string | null; drafts?: Draft[]; send?: SendInfo }) {
  const [tab, setTab] = useState<Tab>(tasks ? "work" : "timeline");
  const tabs = TABS.filter((t) => (t.id !== "vesta" || vesta) && (t.id !== "work" || tasks));
  const consents = [
    { label: "AI disclosure", ok: l.consent.aiDisclosure },
    { label: "TCPA consent (calls + texts)", ok: l.consent.tcpa },
    { label: "E-SIGN consent", ok: l.consent.esign },
    { label: "Call recording consent", ok: l.consent.recording },
  ];
  const openConditions = l.conditions.filter((c) => c.status === "Open").length;

  return (
    <div className="stack">
      <div>
        <Link href="/loans" className="btn link" style={{ paddingLeft: 0, textDecoration: "none" }}>Back to loans</Link>
      </div>

      <header className="card" style={{ padding: "18px 20px", gap: 14 }}>
        <div className="btn-row" style={{ justifyContent: "space-between", alignItems: "flex-start", gap: 16 }}>
          <div className="cell-col" style={{ gap: 4 }}>
            <div className="btn-row" style={{ alignItems: "center" }}>
              <h1 style={{ fontSize: 22 }}>{l.name}</h1>
              <span className={`pill ${l.health}`}>{HEALTH_LABEL[l.health]}</span>
              {l.source === "call_leads" ? <span className="pill info">Lead</span> : null}
              {l.source === "call_leads" ? <ArchiveLead l={l} /> : null}
              {l.source === "vesta" ? <span className="pill info">Live from Vesta</span> : null}
            </div>
            <span className="muted">{l.purpose} · {l.amount} · {l.program} · {l.state} · Vesta {l.vesta}</span>
            {l.phone || l.email ? <span className="small muted">{[l.phone, l.email].filter(Boolean).join(" · ")}</span> : null}
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(120px, auto))", gap: "4px 24px", fontSize: 12 }}>
            <span className="muted">Rate / lock</span><span className="muted">Target closing</span><span className="muted">Owner</span>
            <strong>{l.lock}</strong><strong>{l.closing || "Not set"}</strong><strong>{aging?.owner ?? l.owner}</strong>
          </div>
        </div>
        <div className="btn-row" style={{ alignItems: "center" }}>
          {consents.map((c) => (
            <span key={c.label} className={c.ok === null ? "pill muted" : c.ok ? "pill ok" : "pill attention"}>
              {c.label}: {c.ok === null ? "not tracked yet" : c.ok ? "yes" : "missing"}
            </span>
          ))}
          <span className={`pill ${l.tridState}`}>TRID: {l.trid}</span>
        </div>
        {aging && l.source === "vesta" ? (
          <>
            <div className="status-line">{statusLine(aging, tasks?.summary.next)}</div>
            <div className="btn-row" style={{ alignItems: "center", justifyContent: "space-between" }}>
              {aging.stuck ? <span className="pill attention">Stuck: {aging.stuckWhy}</span> : <span />}
              {owners ? <OwnerPicker loanId={l.id} a={aging} owners={owners} /> : null}
            </div>
            {trackingNote ? <span className="small muted">{trackingNote}</span> : null}
          </>
        ) : null}
      </header>

      {l.source === "vesta" ? (
        <div className="tracker" aria-label="Vesta stages">
          <div className="tracker-inner">
            {VESTA_STAGES.slice(0, 9).map((s, i) => {
              const cur = aging?.stageIndex ?? -1;
              const h = [...(history ?? [])].reverse().find((x) => x.stage.trim().toLowerCase() === s.name.toLowerCase());
              return (
                <div key={s.name} className={i < cur ? "step done" : i === cur ? "step current" : "step"}>
                  <div className="step-line"><span className="step-dot" /><span className="step-bar" /></div>
                  <span className="step-name">{s.name}</span>
                  <span style={{ fontSize: 11, color: "var(--ink-700)" }}>
                    {h ? `${h.estimated ? "by " : ""}${day(h.enteredAt)}` : i === cur && aging?.enteredAt ? `${aging.estimated ? "by " : ""}${day(aging.enteredAt)}` : ""}
                  </span>
                  {i === cur && aging?.stageDays !== null && aging?.stageDays !== undefined ? (
                    <span className={aging.stageOver ? "late-text" : aging.stageNear ? "risk-text" : "muted"} style={{ fontSize: 11, fontWeight: 700 }}>{aging.stageDays} of {aging.stageTarget ?? "?"} bd</span>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="tracker">
          <div className="tracker-inner">
            {STAGES.slice(0, 3).map((s, i) => (
              <div key={s} className={i < l.stage ? "step done" : i === l.stage ? "step current" : "step"}>
                <div className="step-line"><span className="step-dot" /><span className="step-bar" /></div>
                <span className="step-name">{s}</span>
                <span className="small muted" style={{ fontSize: 11 }}>{STAGE_SOURCES[i]}</span>
                <span style={{ fontSize: 11, color: "var(--ink-700)" }}>{i <= l.stage ? l.dates[i] ?? "" : ""}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="row-wrap">
        <div className="stack" style={{ flex: "999 1 560px", minWidth: 0 }}>
          <div role="tablist" aria-label="Loan file sections" className="tabs">
            {tabs.map((t) => (
              <button key={t.id} type="button" role="tab" className="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}>{t.label}</button>
            ))}
          </div>

          {tab === "work" && tasks ? <LoanWorkbench p={tasks} work={work ?? null} pricing={pricing ?? null} drafts={drafts ?? []} send={send ?? null} loanName={l.name} /> : null}
          {tab === "vesta" && vesta ? <VestaDetails d={vesta} /> : null}

          {tab === "overview" && vesta ? <ConditionsPanel loanRef={l.id} cards={vesta.conditionCards} notes={vesta.notes} vestaUrl={tasks?.vestaUrl ?? null} /> : null}
          {tab === "overview" && !vesta ? (
            <div className="stack">
              <section className="card facts">
                <div className="fact"><span className="small muted">Stage</span><strong>{l.source === "vesta" ? aging?.stageName ?? l.vestaStage ?? "Unknown" : `${STAGES[l.stage]} (${STAGE_SOURCES[l.stage]})`}</strong></div>
                <div className="fact"><span className="small muted">Waiting on</span><strong>{l.waiting}</strong></div>
                <div className="fact"><span className="small muted">Bot working it now</span><span className="ai-tag">{l.bot}</span><span style={{ fontSize: 13 }}>{l.botNow}</span></div>
              </section>
              {l.facts && l.facts.length > 0 ? (
                <section className="card">
                  <h2>From Vesta</h2>
                  <div className="facts">
                    {l.facts.map((x) => (
                      <div key={x.label} className="fact"><span className="small muted">{x.label}</span><strong>{x.value}</strong></div>
                    ))}
                  </div>
                </section>
              ) : null}
              {l.callSummary ? (
                <section className="card">
                  <h2>Voice agent call summary</h2>
                  <span style={{ whiteSpace: "pre-line" }}>{l.callSummary}</span>
                </section>
              ) : null}
              <section className="card">
                <h2>Conditions from Vesta <span className="muted" style={{ fontWeight: 400, fontSize: 13 }}>· {openConditions} open</span></h2>
                {l.conditions.map((c) => (
                  <div key={c.text} className="line-item" style={{ gridTemplateColumns: "minmax(0, 1fr) 150px 96px", alignItems: "center" }}>
                    <span>{c.text}</span>
                    <span className="small muted">{c.owner}</span>
                    <span><span className={c.status === "Open" ? "pill waiting" : c.status === "Received" ? "pill info" : "pill ok"}>{c.status}</span></span>
                  </div>
                ))}
                {l.conditions.length === 0 ? <span className="muted">No conditions yet. They appear once the application is in Vesta and underwriting issues them.</span> : null}
              </section>
            </div>
          ) : null}

          {tab === "timeline" ? <Timeline loan={l} t={timeline} /> : null}
        </div>

      </div>
    </div>
  );
}
