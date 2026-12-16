"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { Alert, ChecklistSummary, ComputedTask, ConfirmQuestion, DoneBy, DoneVia, KeyDate, TaskStatus } from "@/lib/tasks/engine";
import { CLEARED, STATUS_LABEL, VIA_LABEL, dueText } from "@/lib/tasks/engine";
import type { LoanFacts } from "@/lib/tasks/facts";
import { DATE_LABELS, FACT_LABELS } from "@/lib/tasks/facts";
import { BOT_BY_ID, GATE_LABEL, LOAN_TYPE_LABEL, PHASES, ROLE_LABEL, SOURCE_BY_ID } from "@/lib/tasks/map";
import type { StageProgress } from "@/lib/tasks/stages";
import type { TaskEvent } from "@/lib/tasks/store";
import { PLANNABLE_TASKS, vestaActionFor } from "@/lib/tasks/vesta-actions";
import {
  logNudge,
  markNotApplicable,
  markTaskDone,
  proposePlanAction,
  setLoanFact,
  setLoanFacts,
  finishStageForTestAction,
  proposeStageMoveAction,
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
};

const TONE: Record<TaskStatus, string> = {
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

type Filter = "open" | "all" | "people" | "late" | "gates" | "week" | "borrower";
const FILTERS: { id: Filter; label: string }[] = [
  { id: "open", label: "Open" },
  { id: "people", label: "Needs a person" },
  { id: "late", label: "Late or at risk" },
  { id: "gates", label: "Hard gates" },
  { id: "week", label: "Due in 5 business days" },
  { id: "borrower", label: "Waiting on others" },
  { id: "all", label: "Everything" },
];

const fmt = (iso: string | null | undefined) =>
  iso ? new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }) : "—";
const fmtTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "—";

export function LoanTasks(p: LoanTasksProps) {
  const [filter, setFilter] = useState<Filter>("open");
  const [bot, setBot] = useState("");
  const [q, setQ] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const s = p.summary;

  // Links like /loans/x#task-CT-08 open that task.
  useEffect(() => {
    const m = /^#task-(.+)$/.exec(window.location.hash);
    if (!m) return;
    setFilter("all");
    setOpenId(m[1]);
    setTimeout(() => document.getElementById(`task-${m[1]}`)?.scrollIntoView({ block: "center" }), 100);
  }, []);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return p.tasks.filter((x) => {
      const open = !CLEARED.includes(x.status);
      if (bot && x.t.owner_bot !== bot) return false;
      if (needle && !`${x.t.id} ${x.t.task}`.toLowerCase().includes(needle)) return false;
      switch (filter) {
        case "open": return open;
        case "people": return x.status === "needs_human";
        case "late": return x.late || x.atRisk;
        case "gates": return x.t.hard_gate && x.status !== "not_applicable";
        case "week": return open && x.daysLeft !== null && x.daysLeft <= 5;
        case "borrower": return x.status === "waiting_on_borrower" || x.status === "waiting_on_third_party";
        default: return true;
      }
    });
  }, [p.tasks, filter, bot, q]);

  const botsHere = [...new Set(p.tasks.map((x) => x.t.owner_bot))];

  return (
    <div className="stack">
      {/* Where the loan is */}
      <section className="card" style={{ gap: 12 }}>
        <div className="btn-row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
          <h2>Where this loan is</h2>
          <span className="small muted">Vesta stage: <strong style={{ color: "var(--text)" }}>{p.vestaStageName ?? "not set"}</strong>{p.vestaUrl ? <> · <a href={p.vestaUrl} target="_blank" rel="noreferrer">Open in Vesta</a></> : null}</span>
        </div>
        {p.offPath ? <div className="banner warn">This loan is {p.offPath} in Vesta. Only adverse action, HMDA and record-keeping tasks still matter.</div> : null}
        <div className="stage-track" role="list" aria-label="Vesta stages">
          {p.stages.map((st, i) => (
            <div key={st.stage.name} role="listitem" className={`stage ${st.state}`} title={st.stage.phases.length ? `Task phases: ${st.stage.phases.join(", ")}` : ""}>
              <span className="stage-bar" />
              <span className="stage-name">{i === p.currentStage ? "▸ " : ""}{st.stage.name}</span>
              <span className="stage-sub">
                {st.total ? `${st.done}/${st.total} done` : "—"}
                {st.state === "behind" ? ` · ${st.openHardGates} hard gate${st.openHardGates === 1 ? "" : "s"} open` : st.late ? ` · ${st.late} late` : ""}
              </span>
            </div>
          ))}
        </div>
        {p.stageOptions.length || p.canTest ? <StageControls p={p} /> : null}
        <div className="sum-row">
          <Sum label="Now working on" value={s.currentPhase ?? "—"} />
          <Sum label="Next deadline" value={s.next ? `${s.next.id} · ${fmt(s.next.dueDate)}` : "None set"} sub={s.next ? `${s.next.daysLeft !== null && s.next.daysLeft < 0 ? `${-s.next.daysLeft} bd late` : s.next.daysLeft === 0 ? "due today" : `${s.next.daysLeft} bd left`}${s.next.hardGate ? " · hard gate" : ""}` : undefined} tone={s.next && (s.next.daysLeft ?? 9) < 0 ? "late" : undefined} />
          <Sum label="Late" value={String(s.late)} sub={s.lateHardGates ? `${s.lateHardGates} hard gate${s.lateHardGates === 1 ? "" : "s"}` : "no hard gates"} tone={s.lateHardGates ? "late" : s.late ? "soon" : undefined} onClick={() => setFilter("late")} />
          <Sum label="Needs a person" value={String(s.needsHuman)} onClick={() => setFilter("people")} tone={s.needsHuman ? "soon" : undefined} />
          <Sum label="Waiting on borrower" value={String(s.waitingOnBorrower)} onClick={() => setFilter("borrower")} />
          <Sum label="Done" value={`${s.done} of ${s.total}`} />
        </div>
      </section>

      {p.alerts.length ? (
        <div className="stack" style={{ gap: 6 }}>
          {p.alerts.map((a) => (
            <div key={a.text} className={a.tone === "attention" ? "banner bad" : a.tone === "warn" ? "banner warn" : "banner"}>{a.text}</div>
          ))}
        </div>
      ) : null}
      {!p.saved ? <div className="banner warn">Computed live, not saved: {p.savedWhy} Sign-offs, waivers and nudges can&apos;t be recorded until it&apos;s saved.</div> : null}

      {/* Key regulatory dates */}
      <section className="card" style={{ gap: 10 }}>
        <div className="btn-row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
          <h2>Dates to watch</h2>
          <span className="small muted">Targets for the team. Never share as a promise to the borrower.</span>
        </div>
        <div className="keydates">
          {p.keyDates.map((k) => (
            <div key={k.key} className={`keydate ${k.tone}`} title={k.basis}>
              <span className="small muted">{k.label}</span>
              <strong>{fmt(k.date)}</strong>
              <span className="keydate-basis">{k.basis}</span>
            </div>
          ))}
        </div>
      </section>

      {/* Facts to confirm */}
      <FactsPanel loanRef={p.loanRef} facts={p.facts} toConfirm={p.toConfirm} />

      {/* State */}
      {p.state ? <StateDetails s={p.state} /> : null}

      {/* Filters */}
      <div className="card" style={{ gap: 10 }}>
        <div className="btn-row">
          {FILTERS.map((f) => (
            <button key={f.id} type="button" className="chip sm" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>{f.label}</button>
          ))}
        </div>
        <div className="btn-row" style={{ alignItems: "center" }}>
          <select className="input" style={{ flex: "0 1 240px" }} value={bot} onChange={(e) => setBot(e.target.value)} aria-label="Bot">
            <option value="">Every bot</option>
            {botsHere.map((b) => <option key={b} value={b}>{BOT_BY_ID.get(b)?.name ?? b}</option>)}
          </select>
          <input className="input" style={{ flex: "1 1 200px" }} placeholder="Search tasks or IDs" value={q} onChange={(e) => setQ(e.target.value)} />
          <span className="small muted">{rows.length} task{rows.length === 1 ? "" : "s"}</span>
        </div>
      </div>

      {/* Tasks by phase */}
      {PHASES.map((ph) => {
        const all = p.tasks.filter((x) => x.t.phase === ph.name && x.status !== "not_applicable");
        const mine = rows.filter((x) => x.t.phase === ph.name);
        if (!mine.length && filter !== "all") return null;
        const doneN = all.filter((x) => CLEARED.includes(x.status)).length;
        const lateN = all.filter((x) => x.late).length;
        const isCollapsed = collapsed[ph.name] ?? (filter === "all" ? false : doneN === all.length && all.length > 0);
        return (
          <section key={ph.id} className="card phase" style={{ gap: 0, padding: 0 }}>
            <button type="button" className="phase-head" aria-expanded={!isCollapsed} onClick={() => setCollapsed((c) => ({ ...c, [ph.name]: !isCollapsed }))}>
              <span style={{ fontWeight: 700 }}>{ph.order}. {ph.name}</span>
              <span className="phase-meter"><span style={{ width: `${all.length ? Math.round((doneN / all.length) * 100) : 0}%` }} /></span>
              <span className="small muted">{doneN}/{all.length} done{lateN ? <> · <span style={{ color: "#A3261B", fontWeight: 600 }}>{lateN} late</span></> : null}</span>
            </button>
            {!isCollapsed ? (
              <div>
                {mine.map((x) => (
                  <TaskRowView key={x.t.id} x={x} open={openId === x.t.id} onToggle={() => setOpenId(openId === x.t.id ? null : x.t.id)} loanRef={p.loanRef} events={p.events.filter((e) => e.template_id === x.t.id)} canWrite={p.saved} jump={(id) => { setFilter("all"); setOpenId(id); setTimeout(() => document.getElementById(`task-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 50); }} />
                ))}
                {!mine.length ? <div className="small muted" style={{ padding: "10px 16px" }}>Nothing here for this filter.</div> : null}
              </div>
            ) : null}
          </section>
        );
      })}

      <details className="card">
        <summary style={{ cursor: "pointer", fontWeight: 600 }}>Activity log ({p.events.length})</summary>
        <div className="stack" style={{ gap: 4, marginTop: 8 }}>
          {p.events.slice(0, 120).map((e) => (
            <div key={e.id} className="small" style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <span className="muted" style={{ minWidth: 120 }}>{fmtTime(e.at)}</span>
              <span className="mono" style={{ minWidth: 56 }}>{e.template_id ?? "loan"}</span>
              <span style={{ fontWeight: 600 }}>{e.kind}</span>
              <span>{describe(e)}</span>
              <span className="muted">by {e.actor}</span>
            </div>
          ))}
          {!p.events.length ? <span className="small muted">Nothing recorded yet.</span> : null}
        </div>
      </details>
    </div>
  );
}

function describe(e: TaskEvent): string {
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

function Sum({ label, value, sub, tone, onClick }: { label: string; value: string; sub?: string; tone?: "late" | "soon"; onClick?: () => void }) {
  const body = (
    <>
      <span className="small muted">{label}</span>
      <strong style={{ fontSize: 16, color: tone === "late" ? "#A3261B" : tone === "soon" ? "#7A4A00" : undefined }}>{value}</strong>
      {sub ? <span className="small muted">{sub}</span> : null}
    </>
  );
  return onClick ? <button type="button" className="sum" onClick={onClick}>{body}</button> : <div className="sum">{body}</div>;
}

function TaskRowView({ x, open, onToggle, loanRef, events, canWrite, jump }: { x: ComputedTask; open: boolean; onToggle: () => void; loanRef: string; events: TaskEvent[]; canWrite: boolean; jump: (id: string) => void }) {
  const t = x.t;
  const due = dueText(x);
  const role = t.human_role ? ROLE_LABEL[t.human_role] ?? t.human_role : null;
  return (
    <div id={`task-${t.id}`} className={`task ${open ? "open" : ""} ${x.status === "not_applicable" ? "na" : ""}`}>
      <button type="button" className="task-line" onClick={onToggle} aria-expanded={open}>
        <span><span className={`pill ${TONE[x.status]}`}>{STATUS_LABEL[x.status]}</span></span>
        <span className="cell-col" style={{ minWidth: 0 }}>
          <span style={{ fontWeight: 600 }}>
            <span className="mono task-id">{t.id}</span> {t.task}
          </span>
          <span className="small muted">
            {t.hard_gate ? <span className="gate">Hard gate</span> : null}
            {x.note ?? t.target.text}
          </span>
        </span>
        <span className={`small ${x.late ? "late-text" : x.atRisk ? "risk-text" : ""}`} style={{ fontWeight: x.late || x.atRisk ? 700 : 500 }}>
          {due}
          {x.dueDate && !CLEARED.includes(x.status) ? <span className="muted" style={{ display: "block", fontWeight: 400 }}>{fmt(x.dueDate)}</span> : null}
          {x.completedAt ? <span className="muted" style={{ display: "block", fontWeight: 400 }}>Done {fmt(x.completedAt)}</span> : null}
        </span>
        <span className="cell-col" style={{ gap: 4 }}>
          <span className="ai-tag">{t.owner_bot_name}</span>
          {t.human_required === "required" ? <span className={`small ${x.signedOff ? "" : "risk-text"}`}>{x.signedOff ? "✓ " : ""}{role} sign-off</span> : role ? <span className="small muted">{role} reviews</span> : null}
        </span>
      </button>
      {open ? <TaskDetail x={x} loanRef={loanRef} events={events} canWrite={canWrite} jump={jump} /> : null}
    </div>
  );
}

/** Move the loan to another Vesta stage (a bot plan someone OKs), and the BETA test shortcut. */
function StageControls({ p }: { p: LoanTasksProps }) {
  const { pending, msg, run } = useAct();
  const next = p.stageOptions.find((n) => p.stages.findIndex((st) => st.stage.name.toLowerCase() === n.toLowerCase()) > p.currentStage) ?? p.stageOptions[0] ?? "";
  const [to, setTo] = useState(next);
  const testable = p.stages.map((st, i) => ({ st, i })).filter(({ st }) => st.total > st.done);
  const [testStage, setTestStage] = useState(String(testable.find(({ i }) => i >= p.currentStage)?.i ?? testable[0]?.i ?? ""));
  return (
    <div className="stack" style={{ gap: 6 }}>
      {p.stageOptions.length ? (
        <div className="btn-row small" style={{ alignItems: "center" }}>
          <span className="muted">Move in Vesta to</span>
          <select className="input" style={{ flex: "0 1 200px" }} value={to} onChange={(e) => setTo(e.target.value)} aria-label="Move to stage">
            {p.stageOptions.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
          <button type="button" className="btn" disabled={pending || !to} onClick={() => run(() => proposeStageMoveAction(p.loanRef, p.vestaStageName, to))}>Have a bot plan it</button>
          <span className="muted">Runs only after someone OKs it in Inbox, Bot plans.</span>
        </div>
      ) : null}
      {p.canTest && testable.length ? (
        <div className="btn-row small" style={{ alignItems: "center" }}>
          <span className="pill attention">BETA test</span>
          <select className="input" style={{ flex: "0 1 200px" }} value={testStage} onChange={(e) => setTestStage(e.target.value)} aria-label="Stage to finish">
            {testable.map(({ st, i }) => <option key={st.stage.name} value={i}>{st.stage.name} ({st.total - st.done} open)</option>)}
          </select>
          <button type="button" className="btn" disabled={pending || testStage === ""} onClick={() => run(() => finishStageForTestAction(p.loanRef, Number(testStage)))}>Mark its open tasks done</button>
          <span className="muted">Test loans only: marks every open task in the stage done, with test sign-offs, logged as a test run.</span>
        </div>
      ) : null}
      {msg ? <span className="small" style={{ color: msg.ok ? "var(--emerald-800)" : "#A3261B" }}>{msg.text}</span> : null}
    </div>
  );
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

function TaskDetail({ x, loanRef, events, canWrite, jump }: { x: ComputedTask; loanRef: string; events: TaskEvent[]; canWrite: boolean; jump: (id: string) => void }) {
  const t = x.t;
  const { pending, msg, run } = useAct();
  const [evidence, setEvidence] = useState("");
  const [via, setVia] = useState<"vesta_ui" | "outside_vesta">("vesta_ui");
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
        <Fact k="Do it in Vesta" v={`${action.ui} · ${action.api}`} />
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
          {open && x.status !== "needs_human" ? (
            <div className="btn-row" style={{ alignItems: "center" }}>
              <input className="input" placeholder={`Evidence: ${t.output}`} value={evidence} onChange={(e) => setEvidence(e.target.value)} />
              <select className="input" style={{ maxWidth: 170 }} value={via} onChange={(e) => setVia(e.target.value as typeof via)} aria-label="Where the work was done">
                <option value="vesta_ui">Done in Vesta</option>
                <option value="outside_vesta">Done outside Vesta</option>
              </select>
              <button type="button" className="btn primary" disabled={pending || x.blockedBy.length > 0 || x.openGatesUpstream.length > 0} onClick={() => run(() => markTaskDone(loanRef, t.id, evidence, via))}>Mark done</button>
            </div>
          ) : null}
          {open && x.status === "ready" && PLANNABLE_TASKS.includes(t.id) ? (
            <div className="btn-row small" style={{ alignItems: "center" }}>
              <button type="button" className="btn" disabled={pending} onClick={() => run(() => proposePlanAction(loanRef, t.id))}>Have the {t.owner_bot_name} bot plan it</button>
              <span className="muted">The bot writes what it will do in Vesta; it runs only after someone OKs it in Inbox, Bot plans.</span>
            </div>
          ) : null}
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

function FactsPanel({ loanRef, facts, toConfirm }: { loanRef: string; facts: LoanFacts; toConfirm: LoanTasksProps["toConfirm"] }) {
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

function StateDetails({ s }: { s: StateCard }) {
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
