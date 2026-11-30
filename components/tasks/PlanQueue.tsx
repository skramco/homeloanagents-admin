"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { decidePlanAction } from "@/app/(app)/task-actions";
import type { BotPlan } from "@/lib/tasks/plans";

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";

const STATUS: Record<BotPlan["status"], { label: string; tone: string }> = {
  proposed: { label: "Waiting for OK", tone: "info" },
  running: { label: "Running", tone: "info" },
  done: { label: "Done", tone: "ok" },
  failed: { label: "Failed", tone: "attention" },
  rejected: { label: "Rejected", tone: "muted" },
  expired: { label: "Not run", tone: "muted" },
};

export type PlanView = BotPlan & { loanName: string; task: string; botName: string; canApprove: boolean };

export function PlanQueue({ open, recent }: { open: PlanView[]; recent: PlanView[] }) {
  return (
    <div className="stack">
      <div className="card stack" style={{ gap: 10 }}>
        <span className="section-label">Waiting for your OK · {open.length}</span>
        {open.length ? open.map((p) => <PlanCard key={p.id} p={p} />) : <span className="muted">No bot plans waiting.</span>}
      </div>
      <div className="card stack" style={{ gap: 10 }}>
        <span className="section-label">Decided · what was approved and what happened</span>
        {recent.length ? recent.map((p) => <PlanCard key={p.id} p={p} />) : <span className="muted">Nothing decided yet.</span>}
      </div>
    </div>
  );
}

function PlanCard({ p }: { p: PlanView }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [reason, setReason] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const decide = (d: "approve" | "reject") =>
    start(async () => {
      const r = await decidePlanAction(p.id, d, reason);
      setMsg(r.ok ? r.note ?? "Saved." : r.error);
      router.refresh();
    });
  const s = STATUS[p.status];
  return (
    <div className="stack" style={{ gap: 6, borderTop: "1px solid var(--line, #e6e2d8)", paddingTop: 10 }}>
      <div className="btn-row" style={{ justifyContent: "space-between", alignItems: "center" }}>
        <span>
          <span className={`pill ${s.tone}`} style={{ marginRight: 8 }}>{s.label}</span>
          <strong>{p.botName}</strong> · <Link href={`/loans/${p.loan_ref}#task-${p.template_id}`}>{p.loanName}</Link> · <span className="mono">{p.template_id}</span> {p.task}
        </span>
        <span className="small muted">{p.vesta_env.toUpperCase()} · written {when(p.proposed_at)}</span>
      </div>
      <span style={{ fontSize: 14 }}>{p.summary}</span>
      <div className="detail-grid">
        <div className="fact">
          <span className="small muted">The plan{p.status === "proposed" ? "" : " that was approved"}</span>
          <ol className="small" style={{ margin: 0, paddingLeft: 18 }}>
            {p.steps.map((st, i) => (
              <li key={i}>
                <span className="mono">{st.method} {st.path}</span>
                {st.body !== undefined ? <pre className="mono small" style={{ whiteSpace: "pre-wrap", margin: "2px 0" }}>{JSON.stringify(st.body, null, 2)}</pre> : null}
                <span className="muted"> {st.why}</span>
              </li>
            ))}
          </ol>
          <span className="small muted">
            Acts as Vesta user {p.acting_vesta_user_name ? `${p.acting_vesta_user_name} (${p.acting_vesta_user})` : p.acting_vesta_user}. {p.completes_task ? "Finishes the task when every step works (sign-offs still apply)." : "Doesn't mark the task done: a person does after checking the result."}
          </span>
        </div>
        {p.results?.length ? (
          <div className="fact">
            <span className="small muted">What happened</span>
            <ol className="small" style={{ margin: 0, paddingLeft: 18 }}>
              {p.results.map((r) => (
                <li key={r.step}>
                  <span className={r.ok ? "" : "attention"}>{r.ok ? "Worked" : "Failed"}</span> <span className="mono">{r.method} {r.path}</span> · {r.status ?? "not sent"}
                  {r.error ? <span> · {r.error}</span> : null}
                  {r.data && r.data !== "null" ? <details><summary className="small">Vesta&apos;s answer</summary><pre className="mono small" style={{ whiteSpace: "pre-wrap" }}>{r.data}</pre></details> : null}
                </li>
              ))}
            </ol>
          </div>
        ) : null}
      </div>
      {p.decided_by ? (
        <span className="small muted">
          {p.status === "rejected" ? "Rejected" : p.status === "expired" ? "Checked" : "Approved"} by {p.decided_by} {when(p.decided_at)}
          {p.reject_reason ? ` · ${p.reject_reason}` : ""}
          {p.finished_at && p.status !== "rejected" ? ` · finished ${when(p.finished_at)}` : ""}
        </span>
      ) : null}
      {p.status === "proposed" ? (
        p.canApprove ? (
          <div className="btn-row" style={{ alignItems: "center" }}>
            <button type="button" className="btn primary" disabled={pending} onClick={() => decide("approve")}>OK, do it</button>
            <input className="input" style={{ maxWidth: 280 }} placeholder="Why not (optional)" value={reason} onChange={(e) => setReason(e.target.value)} />
            <button type="button" className="btn" disabled={pending} onClick={() => decide("reject")}>Reject</button>
            {msg ? <span className="small">{msg}</span> : null}
          </div>
        ) : (
          <span className="small muted">Mark, Lorinn or the task&apos;s {p.vesta_env === "prod" ? "owner (PROD: Mark only)" : "role"} can OK this plan.</span>
        )
      ) : msg ? <span className="small">{msg}</span> : null}
    </div>
  );
}
