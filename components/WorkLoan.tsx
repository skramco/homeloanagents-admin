"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AUS_ENGINES, WORK_FIELDS, type FieldScope, type WorkData } from "@/lib/vesta/work";
import { addIncome, checkJob, loadStageAssignees, pullCredit, moveStageNow, type StageAssignees, recordEconsent, runAus, saveWorkFields, type WorkResult } from "@/app/(app)/work-actions";

export type WorkLoanProps = { data: WorkData; stageName: string | null; stageOptions: string[]; env: string; vestaUrl: string | null };

const SCOPES: { scope: FieldScope; title: string }[] = [
  { scope: "borrower", title: "Borrower" },
  { scope: "property", title: "Property" },
  { scope: "loan", title: "Loan" },
];

function useAct() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const run = (fn: () => Promise<WorkResult>, after?: () => void) =>
    start(async () => {
      const r = await fn();
      setMsg(r.ok ? { ok: true, text: r.note } : { ok: false, text: r.error });
      if (r.ok) {
        after?.();
        router.refresh();
      }
    });
  return { pending, msg, run };
}

const Msg = ({ m }: { m: { ok: boolean; text: string } | null }) => (m ? <span className="small" style={{ color: m.ok ? "var(--emerald-800)" : "#A3261B" }}>{m.text}</span> : null);

/** The loan page tab where a person updates the loan in Vesta without leaving the admin. */
export function WorkLoan(p: WorkLoanProps) {
  return (
    <div className="stack">
      <div className={p.env === "prod" ? "banner warn" : "banner"}>
        Changes here save straight to the Vesta loan ({p.env.toUpperCase()}) and are logged under your name.
        {p.vestaUrl ? <> <a href={p.vestaUrl} target="_blank" rel="noreferrer">Open in Vesta</a> for anything not here yet.</> : null}
      </div>
      <Application d={p.data} />
      <Stage {...p} />
      {SCOPES.map((s) => <Section key={s.scope} scope={s.scope} title={s.title} d={p.data} />)}
      <Income d={p.data} />
      <Actions d={p.data} />
    </div>
  );
}

function Application({ d }: { d: WorkData }) {
  const done = d.application.filter((a) => a.ok).length;
  return (
    <section className="card" style={{ gap: 10 }}>
      <div className="btn-row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
        <h2>Application</h2>
        <span className="small muted">{d.tridDate ? <>TRID application date in Vesta: <strong style={{ color: "var(--text)" }}>{d.tridDate}</strong></> : `${done} of 6 items in Vesta. The application date starts once all six are in.`}</span>
      </div>
      <div className="btn-row">
        {d.application.map((a) => (
          <span key={a.label} className={`pill ${a.ok ? "ok" : a.ok === null ? "muted" : "waiting"}`} title={a.note}>{a.ok ? "✓ " : a.ok === null ? "? " : "Missing: "}{a.label}</span>
        ))}
      </div>
    </section>
  );
}

function Stage({ stageName, stageOptions, data }: WorkLoanProps) {
  const { pending, msg, run } = useAct();
  const [to, setTo] = useState(stageOptions[0] ?? "");
  const [sure, setSure] = useState(false);
  const [who, setWho] = useState<StageAssignees | null>(null);
  const [assignee, setAssignee] = useState("");
  const loanRef = `v-${data.vestaId}`;
  useEffect(() => {
    let live = true;
    setWho(null);
    setAssignee("");
    if (!to) return;
    loadStageAssignees(loanRef, to).then((r) => {
      if (!live) return;
      setWho(r);
      if (r.ok && r.role) setAssignee(r.current?.id ?? "");
    });
    return () => {
      live = false;
    };
  }, [loanRef, to]);
  const needs = who?.ok ? who.role : null;
  const ready = !needs || Boolean(assignee);
  return (
    <section className="card" style={{ gap: 10 }}>
      <div className="btn-row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
        <h2>Stage</h2>
        <span className="small muted">Now in Vesta: <strong style={{ color: "var(--text)" }}>{stageName ?? "not set"}</strong></span>
      </div>
      {stageOptions.length ? (
        <div className="btn-row" style={{ alignItems: "center" }}>
          <select className="input" style={{ flex: "0 1 220px" }} value={to} onChange={(e) => { setTo(e.target.value); setSure(false); }} aria-label="Move to stage">
            {stageOptions.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
          {needs && who?.ok ? (
            <select className="input" style={{ flex: "0 1 240px" }} value={assignee} onChange={(e) => { setAssignee(e.target.value); setSure(false); }} aria-label={needs}>
              <option value="">Pick the {needs}</option>
              {who.people.map((u) => <option key={u.id} value={u.id}>{u.name}{who.current?.id === u.id ? " (assigned now)" : ""}</option>)}
            </select>
          ) : null}
          {sure ? (
            <>
              <button type="button" className="btn primary" disabled={pending} onClick={() => run(() => moveStageNow(loanRef, to, needs ? assignee : undefined), () => setSure(false))}>Yes, move to {to}</button>
              <button type="button" className="btn" disabled={pending} onClick={() => setSure(false)}>Cancel</button>
            </>
          ) : (
            <button type="button" className="btn" disabled={pending || !to || !ready || (to !== "" && who === null)} onClick={() => setSure(true)}>Move in Vesta</button>
          )}
        </div>
      ) : <span className="muted">No other stage to move to.</span>}
      {who && !who.ok ? <span className="small" style={{ color: "#A3261B" }}>{who.error}</span> : null}
      {needs ? <span className="small muted">{to} needs a {needs} on the loan in Vesta. The person you pick becomes its primary {needs}.</span> : null}
      <span className="small muted">Cancel, withdraw and decline stay in Vesta, with their adverse-action steps.</span>
      <Msg m={msg} />
    </section>
  );
}

function Section({ scope, title, d }: { scope: FieldScope; title: string; d: WorkData }) {
  const fields = WORK_FIELDS.filter((f) => f.scope === scope);
  const initial = Object.fromEntries(fields.map((f) => [f.key, d.values[`${scope}.${f.key}`] ?? ""]));
  const [vals, setVals] = useState<Record<string, string>>(initial);
  const { pending, msg, run } = useAct();
  const changed = fields.filter((f) => (vals[f.key] ?? "") !== (initial[f.key] ?? ""));
  return (
    <section className="card" style={{ gap: 10 }}>
      <h2>{title}</h2>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 10 }}>
        {fields.map((f) => (
          <label key={f.key} className="stack" style={{ gap: 4 }}>
            <span className="small muted">{f.label}</span>
            {f.type === "enum" || f.type === "bool" ? (
              <select className="input" value={vals[f.key] ?? ""} onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })}>
                <option value="">Not set</option>
                {f.options!.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            ) : (
              <input
                className="input"
                type={f.type === "date" ? "date" : f.type === "email" ? "email" : "text"}
                inputMode={f.type === "money" || f.type === "int" ? "decimal" : undefined}
                value={vals[f.key] ?? ""}
                placeholder={f.type === "money" ? "$" : undefined}
                onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })}
              />
            )}
          </label>
        ))}
      </div>
      <div className="btn-row" style={{ alignItems: "center" }}>
        <button type="button" className="btn primary" disabled={pending || !changed.length} onClick={() => run(() => saveWorkFields(`v-${d.vestaId}`, scope, Object.fromEntries(changed.map((f) => [f.key, vals[f.key] ?? ""]))))}>
          Save {title.toLowerCase()} to Vesta
        </button>
        {changed.length ? <button type="button" className="btn" disabled={pending} onClick={() => setVals(initial)}>Undo changes</button> : null}
        <Msg m={msg} />
      </div>
    </section>
  );
}

function Income({ d }: { d: WorkData }) {
  const [employer, setEmployer] = useState("");
  const [monthly, setMonthly] = useState("");
  const { pending, msg, run } = useAct();
  return (
    <section className="card" style={{ gap: 10 }}>
      <h2>Income</h2>
      {d.incomes.length ? (
        d.incomes.map((i) => (
          <div key={i.id} className="btn-row" style={{ justifyContent: "space-between" }}>
            <span>{i.label}</span>
            <strong>{i.monthly !== null ? `$${i.monthly.toLocaleString("en-US")}/mo` : "—"}</strong>
          </div>
        ))
      ) : <span className="muted">No income in Vesta yet. Income is one of the six items that start the application date.</span>}
      <div className="btn-row" style={{ alignItems: "center" }}>
        <input className="input" style={{ flex: "1 1 220px" }} placeholder="Employer" value={employer} onChange={(e) => setEmployer(e.target.value)} />
        <input className="input" style={{ flex: "0 1 180px" }} placeholder="Monthly base pay ($)" inputMode="decimal" value={monthly} onChange={(e) => setMonthly(e.target.value)} />
        <button type="button" className="btn primary" disabled={pending || !employer.trim() || !monthly.trim()} onClick={() => run(() => addIncome(`v-${d.vestaId}`, employer, monthly), () => { setEmployer(""); setMonthly(""); })}>Add income to Vesta</button>
      </div>
      <span className="small muted">Adds salaried employment income with stated monthly base pay. Other income types are entered in Vesta for now.</span>
      <Msg m={msg} />
    </section>
  );
}

function Actions({ d }: { d: WorkData }) {
  const { pending, msg, run } = useAct();
  const [method, setMethod] = useState<"Electronic" | "Verbal">("Verbal");
  const [engine, setEngine] = useState(AUS_ENGINES[0].value);
  const [sure, setSure] = useState<string | null>(null);
  const loanRef = `v-${d.vestaId}`;
  const router = useRouter();
  const [aus, setAus] = useState<{ ok: boolean; text: string } | null>(null);
  const [ausBusy, setAusBusy] = useState(false);
  const [credit, setCredit] = useState<{ ok: boolean; text: string } | null>(null);
  const [creditBusy, setCreditBusy] = useState(false);
  const [pullType, setPullType] = useState<"Hard" | "Soft">("Hard");
  const [consent, setConsent] = useState<"Verbal" | "Written" | "Electronic">("Electronic");
  /** Starts a Vesta job and follows it every 3 seconds for up to 2 minutes. */
  const follow = async (kind: "aus" | "credit", start: () => ReturnType<typeof runAus>, set: (m: { ok: boolean; text: string }) => void, busy: (b: boolean) => void) => {
    setSure(null);
    busy(true);
    set({ ok: true, text: "Sending to Vesta…" });
    const r = await start();
    if (!r.ok) {
      set({ ok: false, text: r.error });
      busy(false);
      return;
    }
    set({ ok: true, text: `${r.note} Waiting for the result…` });
    for (let i = 0; i < 40; i++) {
      await new Promise((res) => setTimeout(res, 3000));
      const c = await checkJob(loanRef, kind, r.jobId);
      if (c.done) {
        set({ ok: c.ok, text: c.text });
        busy(false);
        router.refresh();
        return;
      }
    }
    set({ ok: true, text: "Still running after two minutes. Check the result in Vesta." });
    busy(false);
  };
  const submitAus = () => follow("aus", () => runAus(loanRef, engine), setAus, setAusBusy);
  const submitCredit = () => follow("credit", () => pullCredit(loanRef, pullType, consent), setCredit, setCreditBusy);
  return (
    <section className="card" style={{ gap: 12 }}>
      <h2>Actions</h2>
      <div className="btn-row" style={{ alignItems: "center" }}>
        <strong style={{ minWidth: 150 }}>E-SIGN consent</strong>
        {d.econsent === "Accept" ? <span className="pill ok">Accepted in Vesta</span> : (
          <>
            <select className="input" style={{ flex: "0 1 160px" }} value={method} onChange={(e) => setMethod(e.target.value as typeof method)} aria-label="How consent was given">
              <option value="Verbal">Given verbally</option>
              <option value="Electronic">Given electronically</option>
            </select>
            <button type="button" className="btn" disabled={pending} onClick={() => run(() => recordEconsent(loanRef, method))}>Record consent (SU-04)</button>
          </>
        )}
      </div>
      <div className="btn-row" style={{ alignItems: "center" }}>
        <strong style={{ minWidth: 150 }}>Pull credit</strong>
        <select className="input" style={{ flex: "0 1 140px" }} value={pullType} onChange={(e) => { setPullType(e.target.value as typeof pullType); setSure(null); }} aria-label="Pull type">
          <option value="Hard">Hard pull</option>
          <option value="Soft">Soft pull</option>
        </select>
        <select className="input" style={{ flex: "0 1 210px" }} value={consent} onChange={(e) => { setConsent(e.target.value as typeof consent); setSure(null); }} aria-label="How the borrower authorized it">
          <option value="Electronic">Authorized electronically</option>
          <option value="Written">Authorized in writing</option>
          <option value="Verbal">Authorized verbally</option>
        </select>
        {sure === "credit" ? (
          <>
            <button type="button" className="btn primary" disabled={creditBusy} onClick={() => submitCredit()}>Yes, the borrower authorized it: pull {pullType.toLowerCase()} credit</button>
            <button type="button" className="btn" onClick={() => setSure(null)}>Cancel</button>
          </>
        ) : <button type="button" className="btn" disabled={pending || creditBusy} onClick={() => setSure("credit")}>Pull tri-merge (SU-06)</button>}
      </div>
      {credit ? <Msg m={credit} /> : null}
      <span className="small muted">Through Factual Data, all three bureaus, every borrower on the loan. A hard pull shows on the borrower&apos;s credit report.</span>
      <div className="btn-row" style={{ alignItems: "center" }}>
        <strong style={{ minWidth: 150 }}>Run AUS</strong>
        <select className="input" style={{ flex: "0 1 180px" }} value={engine} onChange={(e) => { setEngine(e.target.value); setSure(null); }} aria-label="AUS engine">
          {AUS_ENGINES.map((e) => <option key={e.value} value={e.value}>{e.label}</option>)}
        </select>
        {sure === "aus" ? (
          <>
            <button type="button" className="btn primary" disabled={pending || ausBusy} onClick={() => submitAus()}>Yes, submit to {AUS_ENGINES.find((e) => e.value === engine)?.label}</button>
            <button type="button" className="btn" onClick={() => setSure(null)}>Cancel</button>
          </>
        ) : <button type="button" className="btn" disabled={pending || ausBusy} onClick={() => setSure("aus")}>Submit (SU-08)</button>}
      </div>
      {aus ? <Msg m={aus} /> : null}
      <span className="small muted">AUS needs credit pulled first, plus the borrower&apos;s date of birth and whether they&apos;ll live in the home.</span>
      <span className="small muted">Coming next: send disclosures and order the appraisal. Each needs UFF&apos;s vendor settings in Vesta first.</span>
      <Msg m={msg} />
    </section>
  );
}
