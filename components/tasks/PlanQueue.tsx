"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { decidePlanAction, decidePlansAction } from "@/app/(app)/task-actions";
import type { BotPlan } from "@/lib/tasks/plans";
import { ageText } from "@/lib/aging";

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

export type PlanView = BotPlan & { loanName: string; task: string; botName: string; canApprove: boolean; batchOk?: boolean };

const VERB: Record<string, string> = { GET: "Read", POST: "Create", PUT: "Set", PATCH: "Update" };
const label = (k: string) => k.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]/g, " ").toLowerCase();

/** A plan step in plain words: the step's reason, then the values it sets. */
function plainStep(st: BotPlan["steps"][number]): string {
  const what = st.why?.trim() || `${VERB[st.method] ?? st.method} ${st.path.split("/").filter(Boolean).slice(-1)[0] ?? "record"}`;
  if (st.method === "GET" || st.body === undefined || st.body === null || typeof st.body !== "object") return what;
  const sets = Object.entries(st.body as Record<string, unknown>)
    .filter(([, v]) => v !== null && typeof v !== "object")
    .slice(0, 4)
    .map(([k, v]) => `${label(k)} to ${String(v)}`);
  return sets.length ? `${what} (sets ${sets.join(", ")})` : what;
}

export function PlanQueue({ open, recent }: { open: PlanView[]; recent: PlanView[] }) {
  const groups = new Map<string, PlanView[]>();
  for (const p of open) if (p.canApprove && p.batchOk) groups.set(`${p.bot}:${p.template_id}`, [...(groups.get(`${p.bot}:${p.template_id}`) ?? []), p]);
  return (
    <div className="stack">
      <div className="card stack" style={{ gap: 10 }}>
        <span className="section-label">Waiting for your OK · oldest first · {open.length}</span>
        {Array.from(groups.values()).filter((g) => g.length > 1).map((g) => <BatchOk key={g[0].template_id} plans={g} />)}
        {open.length ? [...open].sort((a, b) => a.proposed_at.localeCompare(b.proposed_at)).map((p) => <PlanCard key={p.id} p={p} />) : <span className="muted">No bot plans waiting.</span>}
      </div>
      <div className="card stack" style={{ gap: 10 }}>
        <span className="section-label">Decided · what was approved and what happened</span>
        {recent.length ? recent.map((p) => <PlanCard key={p.id} p={p} />) : <span className="muted">Nothing decided yet.</span>}
      </div>
    </div>
  );
}

/** OK every open plan of one kind at once, after reading one of them. */
function BatchOk({ plans }: { plans: PlanView[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <div className="banner" style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", justifyContent: "space-between" }}>
      <span><strong>{plans.length} plans</strong> from {plans[0].botName}: {plans[0].task}. They do the same steps on different loans.</span>
      <span className="btn-row" style={{ alignItems: "center" }}>
        <button type="button" className="btn" disabled={pending} onClick={() => start(async () => {
          const r = await decidePlansAction(plans.map((p) => p.id));
          setMsg(r.ok ? r.note ?? "Done." : r.error);
          router.refresh();
        })}>{pending ? "Running…" : `OK all ${plans.length}`}</button>
        {msg ? <span className="small">{msg}</span> : null}
      </span>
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
    <div id={`plan-${p.id}`} className="stack" style={{ gap: 6, borderTop: "1px solid var(--line, #e6e2d8)", paddingTop: 10 }}>
      <div className="btn-row" style={{ justifyContent: "space-between", alignItems: "center" }}>
        <span>
          <span className={`pill ${s.tone}`} style={{ marginRight: 8 }}>{s.label}</span>
          <strong>{p.botName}</strong> · <Link href={`/loans/${p.loan_ref}#task-${p.template_id}`}>{p.loanName}</Link> · <span className="mono">{p.template_id}</span> {p.task}
        </span>
        <span className="small muted">{p.vesta_env.toUpperCase()} · written {when(p.proposed_at)}{p.status === "proposed" ? ` · waiting ${ageText(p.proposed_at)}` : ""}</span>
      </div>
      <span style={{ fontSize: 14 }}>{p.summary}</span>
      <div className="detail-grid">
        <div className="fact">
          <span className="small muted">What it will do in Vesta{p.status === "proposed" ? "" : " (as approved)"}</span>
          <ol style={{ margin: 0, paddingLeft: 18, fontSize: 14 }}>
            {p.steps.map((st, i) => (
              <li key={i}>{plainStep(st)}</li>
            ))}
          </ol>
          <details>
            <summary className="small mono" style={{ cursor: "pointer" }}>Show the {p.steps.length} Vesta API call{p.steps.length === 1 ? "" : "s"}</summary>
            <ol className="small" style={{ margin: "4px 0 0", paddingLeft: 18 }}>
              {p.steps.map((st, i) => (
                <li key={i}>
                  <span className="mono">{st.method} {st.path}</span>
                  {st.body !== undefined ? <pre className="mono small" style={{ whiteSpace: "pre-wrap", margin: "2px 0" }}>{JSON.stringify(st.body, null, 2)}</pre> : null}
                </li>
              ))}
            </ol>
          </details>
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
