"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { TaskSettings } from "@/lib/tasks/engine";
import { BOTS, GATE_LABEL, LOAN_TYPE_LABEL, PHASES, ROLE_LABEL, SOURCE_BY_ID, STATE_CODES, TEMPLATES, type LoanType } from "@/lib/tasks/map";
import { saveTaskSettingsAction, seedTaskMapAction } from "@/app/(app)/task-actions";

export function SeedButton({ seeded }: { seeded: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <span className="btn-row" style={{ alignItems: "center" }}>
      <button type="button" className={seeded ? "btn" : "btn primary"} disabled={pending} onClick={() => start(async () => { const r = await seedTaskMapAction(); setMsg(r.ok ? r.note ?? "Loaded." : r.error); router.refresh(); })}>
        {pending ? "Loading…" : seeded ? "Load the task map again" : "Load the task map into Supabase"}
      </button>
      {msg ? <span className="small">{msg}</span> : null}
    </span>
  );
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function SettingsForm({ settings, canEdit }: { settings: TaskSettings; canEdit: boolean }) {
  const router = useRouter();
  const [s, setS] = useState(settings);
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const toggleDay = (d: number) => setS({ ...s, calendar: { ...s.calendar, openDays: s.calendar.openDays.includes(d) ? s.calendar.openDays.filter((x) => x !== d) : [...s.calendar.openDays, d].sort() } });
  return (
    <div className="stack" style={{ gap: 10 }}>
      <div className="btn-row" style={{ alignItems: "center" }}>
        <span className="small" style={{ minWidth: 220 }}>Open days (general business days)</span>
        {DAYS.map((d, i) => <button key={d} type="button" className="chip sm" aria-pressed={s.calendar.openDays.includes(i)} disabled={!canEdit} onClick={() => toggleDay(i)}>{d}</button>)}
      </div>
      <label className="btn-row small" style={{ alignItems: "center" }}>
        <span style={{ minWidth: 220 }}>Holiday on a weekend</span>
        <select className="input" style={{ flex: "0 1 420px" }} disabled={!canEdit} value={s.calendar.holidayRule} onChange={(e) => setS({ ...s, calendar: { ...s.calendar, holidayRule: e.target.value as TaskSettings["calendar"]["holidayRule"] } })}>
          <option value="conservative">Safer of actual and observed date (until compliance confirms)</option>
          <option value="actual">Actual date only</option>
          <option value="observed">Observed weekday only</option>
        </select>
      </label>
      <label className="btn-row small" style={{ alignItems: "center" }}>
        <span style={{ minWidth: 220 }}>Hours between follow-ups</span>
        <input className="input" type="number" min={12} max={96} style={{ flex: "0 1 100px" }} disabled={!canEdit} value={s.nudgeIntervalHours} onChange={(e) => setS({ ...s, nudgeIntervalHours: Number(e.target.value) })} />
      </label>
      <label className="btn-row small" style={{ alignItems: "center" }}>
        <span style={{ minWidth: 220 }}>Escalate to the MLO after</span>
        <input className="input" type="number" min={1} max={10} style={{ flex: "0 1 100px" }} disabled={!canEdit} value={s.maxNudges} onChange={(e) => setS({ ...s, maxNudges: Number(e.target.value) })} /> follow-ups
      </label>
      <label className="btn-row small" style={{ alignItems: "center" }}>
        <span style={{ minWidth: 220 }}>A hard gate is at risk within</span>
        <input className="input" type="number" min={0} max={10} style={{ flex: "0 1 100px" }} disabled={!canEdit} value={s.riskBusinessDays} onChange={(e) => setS({ ...s, riskBusinessDays: Number(e.target.value) })} /> business days
      </label>
      {canEdit ? (
        <div className="btn-row" style={{ alignItems: "center" }}>
          <button type="button" className="btn primary" disabled={pending} onClick={() => start(async () => { const r = await saveTaskSettingsAction(s); setMsg(r.ok ? "Saved. Every checklist uses these now." : r.error); router.refresh(); })}>Save settings</button>
          {msg ? <span className="small">{msg}</span> : null}
        </div>
      ) : <span className="small muted">Only Mark can change these.</span>}
    </div>
  );
}

export function TemplateBrowser() {
  const [q, setQ] = useState("");
  const [phase, setPhase] = useState("");
  const [bot, setBot] = useState("");
  const [state, setState] = useState("");
  const [type, setType] = useState("");
  const [gates, setGates] = useState(false);
  const rows = useMemo(() => {
    const n = q.trim().toLowerCase();
    return TEMPLATES.filter((t) =>
      (!n || `${t.id} ${t.task} ${t.hard_deadline_rule ?? ""}`.toLowerCase().includes(n)) &&
      (!phase || t.phase === phase) &&
      (!bot || t.owner_bot === bot) &&
      (!state || (state === "ALL" ? t.states === "ALL" : t.states !== "ALL" && t.states.includes(state))) &&
      (!type || t.loan_types.includes(type as LoanType)) &&
      (!gates || t.hard_gate));
  }, [q, phase, bot, state, type, gates]);
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="btn-row" style={{ alignItems: "center" }}>
        <input className="input" style={{ flex: "1 1 200px" }} placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="input" style={{ flex: "0 1 160px" }} value={phase} onChange={(e) => setPhase(e.target.value)} aria-label="Phase"><option value="">Every phase</option>{PHASES.map((p) => <option key={p.id}>{p.name}</option>)}</select>
        <select className="input" style={{ flex: "0 1 180px" }} value={bot} onChange={(e) => setBot(e.target.value)} aria-label="Bot"><option value="">Every bot</option>{BOTS.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
        <select className="input" style={{ flex: "0 1 140px" }} value={state} onChange={(e) => setState(e.target.value)} aria-label="State"><option value="">Every state</option><option value="ALL">Baseline only</option>{STATE_CODES.map((c) => <option key={c}>{c}</option>)}</select>
        <select className="input" style={{ flex: "0 1 170px" }} value={type} onChange={(e) => setType(e.target.value)} aria-label="Loan type"><option value="">Every loan type</option>{Object.entries(LOAN_TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <button type="button" className="chip sm" aria-pressed={gates} onClick={() => setGates(!gates)}>Hard gates only</button>
        <span className="small muted">{rows.length} of {TEMPLATES.length}</span>
      </div>
      <div className="tmpl-row small muted" style={{ fontWeight: 600 }}><span>ID</span><span>Task</span><span>Timing</span><span>Bot</span><span>Gate</span><span>Human</span></div>
      {rows.map((t) => (
        <details key={t.id} className="tmpl-row" style={{ display: "block" }}>
          <summary className="tmpl-row" style={{ borderBottom: 0, padding: 0, cursor: "pointer" }}>
            <span className="mono">{t.id}</span>
            <span>{t.task}{t.conditional ? <span className="muted"> · only if {t.trigger}</span> : null}{t.states !== "ALL" ? <span className="state-tag">{t.states.join(", ")}</span> : null}</span>
            <span>{t.target.text}</span>
            <span>{t.owner_bot_name}</span>
            <span>{t.hard_gate ? <span className="gate">Hard</span> : null}{GATE_LABEL[t.gate_type]}</span>
            <span>{t.human_required === "none" ? "—" : `${t.human_required}${t.human_role ? `: ${ROLE_LABEL[t.human_role] ?? t.human_role}` : ""}`}</span>
          </summary>
          <div className="detail-grid" style={{ padding: "8px 0 4px" }}>
            <span><span className="muted">Rule:</span> {t.hard_deadline_rule ?? "—"}</span>
            <span><span className="muted">Depends on:</span> {t.depends_on.join(", ") || "—"}</span>
            <span><span className="muted">Unblocks:</span> {t.blocks.join(", ") || "—"}</span>
            <span><span className="muted">Before this:</span> {t.prerequisite_text}</span>
            <span><span className="muted">Proof:</span> {t.output}</span>
            <span><span className="muted">Follow-up:</span> {t.nudge}{t.nudge_detail ? ` (${t.nudge_detail})` : ""}</span>
            <span><span className="muted">Loan types:</span> {t.loan_types.map((l) => LOAN_TYPE_LABEL[l]).join(", ")}</span>
            <span><span className="muted">Sources:</span> {t.sources.map((id) => { const s = SOURCE_BY_ID.get(id); return s ? <a key={id} href={s.url} target="_blank" rel="noreferrer" style={{ marginRight: 6 }}>{s.title}</a> : id; })}</span>
          </div>
        </details>
      ))}
    </div>
  );
}
