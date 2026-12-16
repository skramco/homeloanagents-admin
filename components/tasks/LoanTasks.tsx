"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { Alert, ChecklistSummary, ComputedTask, ConfirmQuestion, DoneBy, DoneVia, KeyDate, TaskStatus } from "@/lib/tasks/engine";
import { CLEARED, VIA_LABEL } from "@/lib/tasks/engine";
import type { LoanFacts } from "@/lib/tasks/facts";
import { DATE_LABELS, FACT_LABELS } from "@/lib/tasks/facts";
import { BOT_BY_ID, GATE_LABEL, LOAN_TYPE_LABEL, ROLE_LABEL, SOURCE_BY_ID } from "@/lib/tasks/map";
import type { StageProgress } from "@/lib/tasks/stages";
import type { TaskEvent } from "@/lib/tasks/store";
import { vestaActionFor } from "@/lib/tasks/vesta-actions";
import { TASK_ACTIONS } from "@/lib/tasks/task-kinds";
import {
  logNudge,
  markNotApplicable,
  setLoanFact,
  setLoanFacts,
  setTaskStatus,
  signOffTask,
  waiveTask,
  type ActionResult,
} from "@/app/(app)/task-actions";

export type StateCard = {
  code: string;
  name: string;
  authority: string;
  taExpires: string | null;
  closingType: string;
  fundingType: string;
  securityInstrument: string;
  communityProperty: string;
  extra: string;
  taxes: string;
  notVerified: string | null;
};

export type LoanTasksProps = {
  loanRef: string;
  tasks: ComputedTask[];
  keyDates: KeyDate[];
  alerts: Alert[];
  toConfirm: ConfirmQuestion[];
  summary: ChecklistSummary;
  facts: LoanFacts;
  stages: StageProgress[];
  currentStage: number;
  offPath: string | null;
  vestaStageName: string | null;
  state: StateCard | null;
  events: TaskEvent[];
  saved: boolean;
  savedWhy: string | null;
  vestaUrl: string | null;
  /** Stages a bot can move this loan to (names as Vesta lists them on the loan). */
  stageOptions: string[];
  /** BETA test shortcut available to this person. */
  canTest: boolean;
  /** Tasks with "Always" on in this Vesta environment. */
  always: string[];
  /** Per Always-able task: why its bot can't run on its own yet, or null. */
  alwaysBlocked: Record<string, string | null>;
  /** Mark or Lorinn (Mark only on PROD). */
  canSetAlways: boolean;
  isMark: boolean;
  /** Who is looking at the page (for sign-off buttons). */
  viewer: string;
  env: string;
  /** The loan's program name, for notes like "AUS not needed for this product". */
  program: string | null;
};

export const TONE: Record<TaskStatus, string> = {
  not_started: "muted",
  blocked: "muted",
  ready: "info",
  in_progress: "info",
  waiting_on_borrower: "waiting",
  waiting_on_third_party: "waiting",
  needs_human: "attention",
  done: "ok",
  waived: "muted",
  not_applicable: "muted",
};

const fmt = (iso: string | null | undefined) =>
  iso ? new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }) : "—";
const fmtTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "—";

export function describe(e: TaskEvent): string {
  const d = e.detail as Record<string, unknown>;
  const via = typeof d.via === "string" && d.via in VIA_LABEL ? ` ${VIA_LABEL[d.via as DoneVia]}` : "";
  const as = d.acting_as_vesta_user ? ` as Vesta user ${d.acting_as_name ? `${d.acting_as_name} (${d.acting_as_vesta_user})` : d.acting_as_vesta_user}` : "";
  if (e.kind === "status") return `${d.from ? `${d.from} → ` : ""}${d.to}${via}${as}${d.note ? ` (${d.note})` : ""}${d.evidence ? ` · ${d.evidence}` : ""}`;
  if (e.kind === "vesta_api") return `${d.method} ${d.path}${as}: ${d.status ?? "not sent"}${d.error ? ` (${String(d.error).slice(0, 120)})` : ""}`;
  if (e.kind === "recompute") {
    if (d.due_from) return `due ${d.due_from} → ${d.due_to}`;
    const ch = d.changed as Record<string, { from: string | null; to: string | null }> | undefined;
    return ch ? Object.entries(ch).map(([k, v]) => `${DATE_LABELS[k as keyof typeof DATE_LABELS] ?? k}: ${v.from ?? "none"} → ${v.to ?? "none"}`).join("; ") : "";
  }
  if (e.kind === "nudge") return `follow-up via ${d.via}`;
  if (e.kind === "signoff") return `${d.role}${d.name ? ` (${d.name})` : ""}${d.note ? `: ${d.note}` : ""}`;
  if (e.kind === "fact") return `${d.key} = ${String(d.value)}${d.why ? ` (${d.why})` : ""}`;
  return Object.values(d).filter((v) => typeof v === "string").join(" · ");
}

function useAct() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const run = (fn: () => Promise<ActionResult>) =>
    start(async () => {
      const r = await fn();
      setMsg(r.ok ? { ok: true, text: r.note ?? "Saved." } : { ok: false, text: r.error });
      if (r.ok) router.refresh();
    });
  return { pending, msg, run };
}

/** "Credit bot, through the Vesta API as Jane Smith (guid) · Dec 2, 3:10 PM", kept apart from the sign-off. */
function doneByText(d: DoneBy, at: string | null): string {
  const who = d.kind === "bot" ? `${d.who} bot` : d.kind === "vesta" ? "Vesta" : d.who;
  const how = d.via ? `, ${VIA_LABEL[d.via]}` : "";
  const as = d.actingAs ? ` as Vesta user ${d.actingAs}` : "";
  return `${who}${how}${as}${at ? ` · ${fmtTime(at)}` : ""}`;
}

export function TaskDetail({ x, loanRef, events, canWrite, jump }: { x: ComputedTask; loanRef: string; events: TaskEvent[]; canWrite: boolean; jump: (id: string) => void }) {
  const t = x.t;
  const { pending, msg, run } = useAct();
  const [reason, setReason] = useState("");
  const [signer, setSigner] = useState("");
  const action = vestaActionFor(t.id, t.owner_bot);
  const open = !CLEARED.includes(x.status);
  const outside = /underwriter|notary/.test(t.human_role ?? "");
  const regulatory = t.gate_type === "regulatory" || t.hard_gate;
  return (
    <div className="task-detail">
      <div className="detail-grid">
        <Fact k="Timing" v={x.dueBasis} />
        {x.windowStart ? <Fact k="Window" v={`${fmt(x.windowStart)} to ${fmt(x.dueDate)}${x.projected ? " (from a scheduled date)" : ""}`} /> : null}
        {x.secondary ? <Fact k="Second checkpoint" v={`${x.secondary.label}: ${fmt(x.secondary.date)}`} /> : null}
        <Fact k="Gate" v={`${GATE_LABEL[t.gate_type]}${t.hard_deadline_rule ? ` · ${t.hard_deadline_rule}` : ""}`} />
        <Fact k="Before this" v={t.prerequisite_text || "Nothing"} />
        <Fact k="Proof of completion" v={t.output} />
        <Fact k="Owner" v={`${t.owner_bot_name} bot · supervised by ${BOT_BY_ID.get(t.owner_bot)?.human_supervisor ?? "—"}`} />
        <Fact k="Human" v={t.human_required === "none" ? "None needed" : `${t.human_required === "required" ? "Sign-off required" : "Reviews on exception"}${t.human_role ? `: ${ROLE_LABEL[t.human_role] ?? t.human_role}` : ""}${x.signoffsNeeded > 1 ? ` (${x.signoffsNeeded} different people)` : ""}`} />
        {TASK_ACTIONS[t.id] ? <Fact k="The button calls Vesta" v={TASK_ACTIONS[t.id].calls} /> : <Fact k="In Vesta" v={`${action.ui}. No API button for this one yet, so Done writes your note on the Vesta loan.`} />}
        {t.nudge !== "no" ? <Fact k="Follow-up" v={`${t.nudge === "yes" ? "Needed" : "Sometimes"}${t.nudge_detail ? `: ${t.nudge_detail}` : ""}${x.nudge ? ` · ${x.nudge.count} sent${x.nudge.last ? `, last ${fmtTime(x.nudge.last)}` : ""}${x.nudge.next ? `, next ${fmtTime(x.nudge.next)}` : ""}` : ""}`} /> : null}
        {x.nudge?.escalate ? <Fact k="Escalated" v={`To the MLO: ${x.nudge.why}`} /> : null}
        {x.evidence ? <Fact k="Evidence" v={`${DATE_LABELS[x.evidence.label as keyof typeof DATE_LABELS] ?? x.evidence.label}: ${fmt(x.evidence.date)} (${x.evidence.source})`} /> : x.row.evidence_ref ? <Fact k="Evidence" v={x.row.evidence_ref} /> : null}
        {x.doneBy ? <Fact k="Work done by" v={doneByText(x.doneBy, x.completedAt)} /> : null}
        {x.needsSignoff ? (
          <Fact k="Signed off by" v={x.row.signoffs.length ? x.row.signoffs.map((s) => `${s.by}${s.name ? ` for ${s.name}` : ""} (${ROLE_LABEL[s.role] ?? s.role}) ${fmtTime(s.at)}`).join("; ") : x.signedOff ? "Recorded in Vesta" : "Not yet"} />
        ) : x.row.signoffs.length ? (
          <Fact k="Signed off by" v={x.row.signoffs.map((s) => `${s.by}${s.name ? ` for ${s.name}` : ""} (${ROLE_LABEL[s.role] ?? s.role}) ${fmtTime(s.at)}`).join("; ")} />
        ) : null}
        {x.row.waived_reason ? <Fact k="Waived" v={`${x.row.waived_reason} (${x.row.waived_by})`} /> : null}
        {t.sources.length ? (
          <div className="fact">
            <span className="small muted">Sources</span>
            <span className="small">{t.sources.map((id, i) => { const s = SOURCE_BY_ID.get(id); return <span key={id}>{i ? " · " : ""}{s ? <a href={s.url} target="_blank" rel="noreferrer">{s.title}</a> : id}</span>; })}</span>
          </div>
        ) : null}
      </div>
      {x.blockedBy.length || x.openGatesUpstream.length ? (
        <div className="btn-row small" style={{ alignItems: "center" }}>
          <span className="muted">{x.blockedBy.length ? "Blocked by" : "Open hard gates upstream"}:</span>
          {[...new Set([...x.blockedBy, ...x.openGatesUpstream])].map((id) => <button key={id} type="button" className="chip sm mono" onClick={() => jump(id)}>{id}</button>)}
        </div>
      ) : null}
      {t.blocks.length ? (
        <div className="btn-row small" style={{ alignItems: "center" }}>
          <span className="muted">Unblocks:</span>
          {t.blocks.map((id) => <button key={id} type="button" className="chip sm mono" onClick={() => jump(id)}>{id}</button>)}
        </div>
      ) : null}

      {canWrite ? (
        <div className="stack" style={{ gap: 8 }}>
          {x.needsSignoff && !x.signedOff && (x.completedAt || x.evidence || x.row.status === "done" || x.status === "needs_human") ? (
            <div className="btn-row" style={{ alignItems: "center" }}>
              {outside ? <input className="input" placeholder={`Name of the ${ROLE_LABEL[t.human_role ?? ""]?.toLowerCase() ?? "signer"}`} value={signer} onChange={(e) => setSigner(e.target.value)} /> : null}
              <input className="input" placeholder="Note (optional)" value={reason} onChange={(e) => setReason(e.target.value)} />
              <button type="button" className="btn primary" disabled={pending} onClick={() => run(() => signOffTask(loanRef, t.id, signer, reason))}>Sign off as {ROLE_LABEL[t.human_role ?? ""] ?? "reviewer"}</button>
            </div>
          ) : null}
          {open ? (
            <div className="btn-row" style={{ alignItems: "center" }}>
              <select className="input" style={{ flex: "0 1 220px" }} defaultValue="" onChange={(e) => e.target.value && run(() => setTaskStatus(loanRef, t.id, e.target.value as TaskStatus))} disabled={pending} aria-label="Set status">
                <option value="">Set status…</option>
                <option value="in_progress">In progress</option>
                <option value="waiting_on_borrower">Waiting on borrower</option>
                <option value="waiting_on_third_party">Waiting on third party</option>
                <option value="needs_human">Needs a person</option>
              </select>
              {x.nudge ? <button type="button" className="btn" disabled={pending} onClick={() => run(() => logNudge(loanRef, t.id, "logged by hand"))}>Log a follow-up sent</button> : null}
              <input className="input" placeholder="Reason" value={reason} onChange={(e) => setReason(e.target.value)} />
              {!regulatory ? <button type="button" className="btn" disabled={pending} onClick={() => run(() => waiveTask(loanRef, t.id, reason))}>Waive</button> : null}
              <button type="button" className="btn" disabled={pending} onClick={() => run(() => markNotApplicable(loanRef, t.id, reason))}>{regulatory ? "Not applicable (Mark or Lorinn)" : "Not applicable"}</button>
            </div>
          ) : x.row.status ? (
            <div><button type="button" className="btn link" disabled={pending} onClick={() => run(() => setTaskStatus(loanRef, t.id, "clear"))}>Reopen</button></div>
          ) : null}
          {msg ? <span className="small" style={{ color: msg.ok ? "var(--emerald-800)" : "#A3261B" }}>{msg.text}</span> : null}
        </div>
      ) : null}

      {events.length ? (
        <div className="stack" style={{ gap: 2 }}>
          <span className="section-label">History</span>
          {events.slice(0, 12).map((e) => (
            <span key={e.id} className="small"><span className="muted">{fmtTime(e.at)}</span> · {e.kind} · {describe(e)} <span className="muted">by {e.actor}</span></span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function Fact({ k, v }: { k: string; v: string }) {
  return (
    <div className="fact">
      <span className="small muted">{k}</span>
      <span className="small">{v}</span>
    </div>
  );
}

export function FactsPanel({ loanRef, facts, toConfirm }: { loanRef: string; facts: LoanFacts; toConfirm: LoanTasksProps["toConfirm"] }) {
  const { pending, msg, run } = useAct();
  const [dateKey, setDateKey] = useState("oldest_doc_date");
  const [dateVal, setDateVal] = useState("");
  // Answers picked here stay on this page until Save sends them all in one call.
  const [draft, setDraft] = useState<Record<string, string | boolean | null>>({});
  const loanType = "loanType" in draft ? (draft.loanType as string | null) : facts.loanType;
  const occupancy = "occupancy" in draft ? (draft.occupancy as string | null) : facts.occupancy;
  const basicsMissing = !loanType || !occupancy || !facts.state;
  const stage = (key: string, value: string | boolean | null, saved: unknown) =>
    setDraft((d) => {
      const n = { ...d };
      if (value === saved || (key in d && d[key] === value && key.startsWith("flag:"))) delete n[key];
      else n[key] = value;
      return n;
    });
  const count = Object.keys(draft).length;
  const save = () =>
    run(async () => {
      const r = await setLoanFacts(loanRef, Object.entries(draft).map(([key, value]) => ({ key, value })));
      if (r.ok) setDraft({});
      return r;
    });
  const questions = toConfirm.filter((c) => c.fact !== "loan_type");
  const answered = questions.filter((c) => `flag:${c.fact}` in draft).length;
  const setAll = (v: boolean) => setDraft((d) => ({ ...d, ...Object.fromEntries(questions.map((c) => [`flag:${c.fact}`, v])) }));
  return (
    <section className="card" style={{ gap: 10 }}>
      <div className="btn-row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
        <h2>Loan facts{toConfirm.length ? <span className="pill warn" style={{ marginLeft: 8 }}>{toConfirm.length} to confirm</span> : null}</h2>
        <span className="small muted">Read from Vesta. Anything set here overrides Vesta for the checklist and is logged.</span>
      </div>
      <div className="btn-row" style={{ alignItems: "center" }}>
        <label className="small">Loan type{" "}
          <select className="input" value={loanType ?? ""} disabled={pending} onChange={(e) => stage("loanType", e.target.value || null, facts.loanType)}>
            <option value="">Unknown</option>
            {Object.entries(LOAN_TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <label className="small">Occupancy{" "}
          <select className="input" value={occupancy ?? ""} disabled={pending} onChange={(e) => stage("occupancy", e.target.value || null, facts.occupancy)}>
            <option value="">Unknown</option>
            <option value="primary">Primary residence</option>
            <option value="second_home">Second home</option>
            <option value="investment">Investment</option>
          </select>
        </label>
        <span className="small">State <strong>{facts.state ?? "unknown"}</strong></span>
        {facts.county ? <span className="small">County <strong>{facts.county}</strong></span> : null}
        {basicsMissing ? <span className="small" style={{ color: "#7A4A00" }}>Fill these in so the right tasks apply.</span> : null}
      </div>
      {questions.length > 1 ? (
        <div className="btn-row" style={{ gap: 6, alignItems: "center" }}>
          <span className="small muted">{answered} of {questions.length} answered ·</span>
          <button type="button" className="btn link" style={{ minHeight: 0, padding: 0 }} disabled={pending} onClick={() => setAll(false)}>All No</button>
          <button type="button" className="btn link" style={{ minHeight: 0, padding: 0 }} disabled={pending} onClick={() => setAll(true)}>All Yes</button>
        </div>
      ) : null}
      {toConfirm.map((c) => {
        const key = `flag:${c.fact}`;
        const v = draft[key];
        return (
          <div key={c.fact} className="confirm-line">
            <span className="small">
              <strong>{c.label}</strong>{" "}
              <span className="muted" title={c.taskNames.join("\n")} style={{ textDecoration: "underline dotted", cursor: "help" }}>{c.effect}</span>
            </span>
            {c.fact === "loan_type" ? null : (
              <span className="btn-row" style={{ gap: 6 }}>
                <button type="button" className="chip sm" aria-pressed={v === true} disabled={pending} onClick={() => stage(key, true, undefined)}>Yes</button>
                <button type="button" className="chip sm" aria-pressed={v === false} disabled={pending} onClick={() => stage(key, false, undefined)}>No</button>
              </span>
            )}
          </div>
        );
      })}
      {count ? (
        <div className="btn-row" style={{ alignItems: "center", position: "sticky", bottom: 0, background: "var(--surface)", padding: "8px 0" }}>
          <button type="button" className="btn primary" disabled={pending} onClick={save}>{pending ? "Saving…" : `Save ${count} answer${count === 1 ? "" : "s"}`}</button>
          <button type="button" className="btn link" disabled={pending} onClick={() => setDraft({})}>Discard</button>
          <span className="small muted">Nothing changes until you save.</span>
        </div>
      ) : null}
      <details>
        <summary className="small" style={{ cursor: "pointer" }}>Answered facts and dates ({Object.keys(facts.flags).length + Object.keys(facts.dates).length})</summary>
        <div className="detail-grid" style={{ marginTop: 8 }}>
          {Object.entries(facts.flags).map(([k, v]) => (
            <div key={k} className="fact">
              <span className="small muted">{FACT_LABELS[k] ?? k}</span>
              <span className="small">{v === null ? "Unknown" : v ? "Yes" : "No"} <span className="muted">({facts.from[`flag:${k}`] ?? "derived"})</span> <button type="button" className="btn link" style={{ minHeight: 0, padding: 0 }} disabled={pending} onClick={() => run(() => setLoanFact(loanRef, `flag:${k}`, null))}>reset</button></span>
            </div>
          ))}
          {Object.entries(facts.dates).map(([k, v]) => (
            <div key={k} className="fact">
              <span className="small muted">{DATE_LABELS[k as keyof typeof DATE_LABELS] ?? k}</span>
              <span className="small">{fmt(v)}{facts.projected[k as keyof typeof facts.projected] ? " (scheduled)" : ""} <span className="muted">({facts.from[`date:${k}`] ?? "—"})</span></span>
            </div>
          ))}
        </div>
        <div className="btn-row" style={{ alignItems: "center", marginTop: 8 }}>
          <select className="input" style={{ flex: "0 1 280px" }} value={dateKey} onChange={(e) => setDateKey(e.target.value)} aria-label="Date to set">
            {Object.entries(DATE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <input className="input" type="date" style={{ flex: "0 1 180px" }} value={dateVal} onChange={(e) => setDateVal(e.target.value)} />
          <button type="button" className="btn" disabled={pending} onClick={() => run(() => setLoanFact(loanRef, `date:${dateKey}`, dateVal || null))}>{dateVal ? "Set date" : "Clear date"}</button>
        </div>
      </details>
      {msg ? <span className="small" style={{ color: msg.ok ? "var(--emerald-800)" : "#A3261B" }}>{msg.text}</span> : null}
    </section>
  );
}

export function StateDetails({ s }: { s: StateCard }) {
  return (
    <details className="card">
      <summary style={{ cursor: "pointer" }}>
        <strong>{s.name}</strong> <span className="muted small">· {s.authority}{s.taExpires ? ` · ends no later than ${fmt(s.taExpires)}` : ""} · {s.closingType} · {s.fundingType} funding</span>
      </summary>
      <div className="detail-grid" style={{ marginTop: 10 }}>
        <Fact k="Security instrument" v={s.securityInstrument} />
        <Fact k="Community property" v={s.communityProperty} />
        <Fact k="Extra state disclosures and tasks" v={s.extra} />
        <Fact k="Taxes and fees to confirm with the settlement agent (not quotes)" v={s.taxes} />
        {s.notVerified ? <Fact k="Not verified yet (internal only until compliance reviews)" v={s.notVerified} /> : null}
      </div>
    </details>
  );
}
