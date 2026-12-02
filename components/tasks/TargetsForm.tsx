"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { saveTargetsAction } from "@/app/(app)/loan-actions";
import { STATUS_LABEL } from "@/lib/tasks/engine";
import type { Targets } from "@/lib/tasks/targets";

/** Days a loan may sit in each Vesta stage, and a task in each waiting status, before it shows as Stuck. */
export function TargetsForm({ targets, why, canEdit }: { targets: Targets; why: Record<string, string>; canEdit: boolean }) {
  const router = useRouter();
  const [t, setT] = useState(targets);
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const dirty = JSON.stringify(t) !== JSON.stringify(targets);
  return (
    <section className="card" style={{ gap: 10 }}>
      <h2>Targets: when a loan counts as stuck</h2>
      <span className="small muted">Business days. A loan past its stage target, or a task past its status target, shows as Stuck on the Command center and Pipeline. Starting guesses; tune them once real data is in.</span>
      <div className="grid-auto" style={{ ["--min" as string]: "220px" }}>
        {Object.entries(t.stages).map(([k, v]) => (
          <label key={k} className="stack" style={{ gap: 4 }}>
            <span className="small"><strong>{k}</strong> <span className="muted">· {why[k] ?? ""}</span></span>
            <input className="input" type="number" min={1} max={60} disabled={!canEdit} value={v} onChange={(e) => setT({ ...t, stages: { ...t.stages, [k]: Number(e.target.value) } })} />
          </label>
        ))}
      </div>
      <div className="grid-auto" style={{ ["--min" as string]: "220px" }}>
        {Object.entries(t.statuses).map(([k, v]) => (
          <label key={k} className="stack" style={{ gap: 4 }}>
            <span className="small"><strong>{STATUS_LABEL[k as keyof typeof STATUS_LABEL]}</strong></span>
            <input className="input" type="number" min={1} max={30} disabled={!canEdit} value={v} onChange={(e) => setT({ ...t, statuses: { ...t.statuses, [k]: Number(e.target.value) } })} />
          </label>
        ))}
        <label className="stack" style={{ gap: 4 }}>
          <span className="small"><strong>Decision SLA</strong> <span className="muted">· hours</span></span>
          <input className="input" type="number" min={1} max={168} disabled={!canEdit} value={t.decisionHours} onChange={(e) => setT({ ...t, decisionHours: Number(e.target.value) })} />
        </label>
      </div>
      {canEdit ? (
        <div className="btn-row" style={{ alignItems: "center" }}>
          <button type="button" className="btn primary" disabled={!dirty || pending} onClick={() => start(async () => { const r = await saveTargetsAction(t); setMsg(r.ok ? "Saved." : r.error); if (r.ok) router.refresh(); })}>Save targets</button>
          {msg ? <span className="small">{msg}</span> : null}
        </div>
      ) : <span className="small muted">Mark or Lorinn can change these.</span>}
    </section>
  );
}
