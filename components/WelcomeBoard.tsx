"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { applyQuoteAction, runPricingAction, saveAnswersAction, type WelcomeResult } from "@/app/(app)/welcome-actions";
import type { SentState, WelcomeRow } from "@/lib/welcome-run";
import type { Quote } from "@/lib/pricing";
import { CITIZENSHIP, CREDIT, FIELD_LABEL, OCCUPANCY, isSpecialProgram, type FieldId } from "@/lib/welcome-fields";

const usd = (n: number | null | undefined, cents = false) =>
  typeof n === "number" ? n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: cents ? 2 : 0 }) : "—";
const when = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";

const SENT: Record<SentState["status"], { label: string; tone: string }> = {
  none: { label: "Not needed", tone: "muted" },
  waiting: { label: "In the Inbox", tone: "waiting" },
  approved: { label: "Approved, not sent", tone: "waiting" },
  sent: { label: "Sent", tone: "ok" },
  rejected: { label: "Rejected", tone: "muted" },
  failed: { label: "Send failed", tone: "attention" },
};

const text = (list: readonly (readonly [string | number, string])[], v: unknown) => list.find(([k]) => k === v)?.[1] ?? (v == null ? "—" : String(v));

function answer(f: FieldId, row: WelcomeRow): string {
  const v = row.answers[f as keyof typeof row.answers] ?? row.fromVesta[f as keyof typeof row.fromVesta];
  if (v === undefined) return "—";
  if (f === "citizenship") return text(CITIZENSHIP, v);
  if (f === "occupancy") return text(OCCUPANCY, v);
  if (f === "creditScore") return row.answers.creditScore ? text(CREDIT, v) : String(v);
  if (f === "monthlyIncome" || f === "monthlyDebts") return usd(v as number);
  if (f === "military") return v ? "Yes" : "No";
  return String(v);
}

function QuoteLine({ q, best }: { q: Quote; best?: boolean }) {
  return (
    <span className="small">
      {best ? <strong>{q.programName}</strong> : q.programName} · {q.rate}% {q.apr ? `(APR ${q.apr}%)` : ""} · {q.points > 0 ? `${q.points} pts cost` : q.points < 0 ? `${Math.abs(q.points)} pts credit` : "par"} ·{" "}
      {usd(q.payment, true)}/mo P&amp;I · {Math.round(q.termMonths / 12)} yr
      {isSpecialProgram(q.programName) ? <span className="pill waiting" style={{ marginLeft: 6 }}>Check income limit or eligibility</span> : null}
    </span>
  );
}

function Card({ row, isMark }: { row: WelcomeRow; isMark: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<WelcomeResult | null>(null);
  const run = (fn: () => Promise<WelcomeResult>) =>
    start(async () => {
      setMsg(null);
      const r = await fn();
      setMsg(r);
      router.refresh();
    });
  const s = row.state;
  const fields: FieldId[] = ["citizenship", "occupancy", "creditScore", "monthlyIncome", "monthlyDebts", "military", "phone"];
  const q = s.quotes;
  const applied = s.applied;
  const pill = (st: SentState | null) => (st ? <span className={`pill ${SENT[st.status].tone}`}>{SENT[st.status].label}{st.at ? ` · ${when(st.at)}` : ""}</span> : <span className="pill muted">After step 4</span>);
  return (
    <section className="card" style={{ gap: 12 }}>
      <div className="btn-row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
        <strong>
          <Link href={`/loans/${encodeURIComponent(row.loan.id)}`}>{row.borrower}</Link> <span className="muted small">{row.loan.vesta} · {usd(row.amount)} {row.loan.purpose}</span>
        </strong>
        <span className="small muted">{row.missing.length ? `Still missing: ${row.missing.map((f) => FIELD_LABEL[f as FieldId]).join(", ")}` : "Has everything pricing needs"}</span>
      </div>

      <div className="grid-auto" style={{ ["--min" as string]: "260px" }}>
        <div className="stack" style={{ gap: 6 }}>
          <span className="small"><strong>1. Welcome email</strong> {pill(row.emails.welcome)}</span>
          <span className="small"><strong>2. Details email</strong> {pill(row.emails.details)}</span>
          <span className="small muted">{s.answeredAt ? `Borrower answered ${when(s.answeredAt)}` : "No answers from the borrower yet"}</span>
        </div>
        <div className="stack" style={{ gap: 2 }}>
          {fields.map((f) => (
            <span key={f} className="small">
              {FIELD_LABEL[f]}: <strong>{answer(f, row)}</strong>
              {row.answers[f as keyof typeof row.answers] !== undefined && row.fromVesta[f as keyof typeof row.fromVesta] === undefined ? <span className="muted"> (borrower)</span> : null}
            </span>
          ))}
          <span className="small">Estimated DTI: <strong>{row.dti ? `${row.dti}%` : "—"}</strong></span>
        </div>
      </div>

      {row.needsCitizenshipSave ? (
        <div className="btn-row" style={{ alignItems: "center" }}>
          <button className="btn" disabled={pending} onClick={() => run(() => saveAnswersAction(row.loan.id))}>Save answers to Vesta</button>
          <span className="small muted">Writes citizenship, occupancy and, for a one-unit home, the number of units onto the Vesta loan as the Intake bot. Pricing needs them on the loan.</span>
        </div>
      ) : null}

      <div className="stack" style={{ gap: 6 }}>
        <div className="btn-row" style={{ alignItems: "center" }}>
          <strong className="small">3. Pricing</strong>
          <button className="btn" disabled={pending} onClick={() => run(() => runPricingAction(row.loan.id))}>{q ? "Run pricing again" : "Run pricing"}</button>
          <span className="small muted">Reads quotes only. Picks the lowest payment within {q?.tolerance ?? 0.5} points of par.</span>
        </div>
        {q ? (
          <div className="stack" style={{ gap: 4 }}>
            <span className="small muted">
              {when(q.at)} by {q.by} · {q.eligible} eligible of {q.total}
              {q.error ? ` · ${q.error}` : ""}
            </span>
            {q.best ? (
              <>
                <div className="btn-row" style={{ alignItems: "center" }}>
                  <span className="pill ok">Best</span> <QuoteLine q={q.best} best />
                  {isMark ? (
                    <button className="btn primary" disabled={pending} onClick={() => run(() => applyQuoteAction(row.loan.id, q.best!.quoteId))}>4. Apply and pull closing costs</button>
                  ) : null}
                </div>
                {q.others.map((o) => (
                  <div key={o.quoteId} className="btn-row" style={{ alignItems: "center" }}>
                    <QuoteLine q={o} />
                    {isMark ? <button className="btn link" disabled={pending} onClick={() => run(() => applyQuoteAction(row.loan.id, o.quoteId))}>Apply this one instead</button> : null}
                  </div>
                ))}
                {!isMark ? <span className="small muted">Mark applies the program, since it sets the rate on the loan.</span> : null}
              </>
            ) : (
              <span className="small">No eligible program near par.{q.reasons.length ? ` Most common reasons: ${q.reasons.join("; ")}.` : ""}</span>
            )}
          </div>
        ) : null}
      </div>

      {applied ? (
        <div className="stack" style={{ gap: 4 }}>
          <span className="small">
            <strong>4. Applied</strong> {applied.ok ? <span className="pill ok">In Vesta</span> : <span className="pill attention">Failed</span>} {when(applied.at)} by {applied.by}: {applied.quote.programName} at {applied.quote.rate}%
          </span>
          {applied.error ? <span className="small">{applied.error}</span> : null}
          {applied.fees ? (
            <span className="small">
              Closing costs {usd(applied.fees.total)} (borrower pays {usd(applied.fees.borrowerPaid)}) · cash to close {usd(applied.fees.cashToClose)}
              {applied.fees.lines.length ? ` · biggest: ${applied.fees.lines.slice(0, 4).map((l) => `${l.name} ${usd(l.amount)}`).join(", ")}` : ""}
            </span>
          ) : null}
          <span className="small"><strong>5. Summary email</strong> {pill(row.emails.summary)}</span>
        </div>
      ) : null}

      {msg ? <div className={msg.ok ? "banner" : "banner warn"}>{msg.message}</div> : null}
    </section>
  );
}

export function WelcomeBoard({ rows, isMark, env }: { rows: WelcomeRow[]; isMark: boolean; env: string }) {
  if (!rows.length) return <div className="card ghost">No new applications in Origination on {env.toUpperCase()}.</div>;
  return (
    <div className="stack" style={{ gap: 12 }}>
      {rows.map((r) => (
        <Card key={r.loan.id} row={r} isMark={isMark} />
      ))}
    </div>
  );
}
