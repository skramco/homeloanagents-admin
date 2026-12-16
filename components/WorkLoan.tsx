"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AUS_ENGINES, WORK_FIELDS, type FieldScope, type JobKind, type WorkData } from "@/lib/vesta/work";
import { addContactAction, listContactsAction, previewDisclosureAction, sendDisclosureAction, type ContactList } from "@/app/(app)/do-actions";
import { addIncome, checkJob, loadStageAssignees, pullCredit, moveStageNow, type JobStart, type StageAssignees, recordEconsent, runAus, saveWorkFields, type WorkResult } from "@/app/(app)/work-actions";

export type WorkLoanProps = { data: WorkData; stageName: string | null; stageOptions: string[]; env: string; vestaUrl: string | null };

/** Pieces of the loan page that write straight to Vesta. Each opens from the task that needs it. */

export const SCOPES: { scope: FieldScope; title: string }[] = [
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

export function Application({ d }: { d: WorkData }) {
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

export function Stage({ stageName, stageOptions, data, next }: Pick<WorkLoanProps, "stageName" | "stageOptions" | "data"> & { next?: string }) {
  const { pending, msg, run } = useAct();
  const [to, setTo] = useState(next && stageOptions.includes(next) ? next : stageOptions[0] ?? "");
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
        <h2>Move the loan</h2>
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

export function Section({ scope, title, d }: { scope: FieldScope; title: string; d: WorkData }) {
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

export function Income({ d }: { d: WorkData }) {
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

type Line = { ok: boolean; text: string };

/** Starts a Vesta job and follows it every 3 seconds for up to 2 minutes. */
function useJob(loanRef: string, kind: JobKind) {
  const router = useRouter();
  const [msg, setMsg] = useState<Line | null>(null);
  const [busy, setBusy] = useState(false);
  const [finished, setFinished] = useState<{ ok: boolean; jobId: string } | null>(null);
  const go = async (start: () => Promise<JobStart>) => {
    setBusy(true);
    setFinished(null);
    setMsg({ ok: true, text: "Sending to Vesta…" });
    const r = await start();
    if (!r.ok) {
      setMsg({ ok: false, text: r.error });
      setBusy(false);
      return;
    }
    setMsg({ ok: true, text: `${r.note} Waiting for the result…` });
    for (let i = 0; i < 40; i++) {
      await new Promise((res) => setTimeout(res, 3000));
      const c = await checkJob(loanRef, kind, r.jobId);
      if (c.done) {
        setMsg({ ok: c.ok, text: c.text });
        setFinished({ ok: c.ok, jobId: r.jobId });
        setBusy(false);
        router.refresh();
        return;
      }
    }
    setMsg({ ok: true, text: "Still running after two minutes. Check the result in Vesta." });
    setBusy(false);
  };
  return { msg, busy, go, finished };
}

export function EconsentBox({ d }: { d: WorkData }) {
  const { pending, msg, run } = useAct();
  const [method, setMethod] = useState<"Electronic" | "Verbal">("Verbal");
  if (d.econsent === "Accept") return <span className="pill ok">E-SIGN consent is accepted in Vesta</span>;
  return (
    <div className="stack" style={{ gap: 6 }}>
      <div className="btn-row" style={{ alignItems: "center" }}>
        <select className="input" style={{ flex: "0 1 180px" }} value={method} onChange={(e) => setMethod(e.target.value as typeof method)} aria-label="How consent was given">
          <option value="Verbal">Given verbally</option>
          <option value="Electronic">Given electronically</option>
        </select>
        <button type="button" className="btn primary" disabled={pending} onClick={() => run(() => recordEconsent(`v-${d.vestaId}`, method))}>Record consent in Vesta</button>
      </div>
      <Msg m={msg} />
    </div>
  );
}

export function CreditBox({ d }: { d: WorkData }) {
  const loanRef = `v-${d.vestaId}`;
  const job = useJob(loanRef, "credit");
  const [sure, setSure] = useState(false);
  const [pullType, setPullType] = useState<"Hard" | "Soft">("Hard");
  const [consent, setConsent] = useState<"Verbal" | "Written" | "Electronic">("Electronic");
  return (
    <div className="stack" style={{ gap: 6 }}>
      <div className="btn-row" style={{ alignItems: "center" }}>
        <select className="input" style={{ flex: "0 1 140px" }} value={pullType} onChange={(e) => { setPullType(e.target.value as typeof pullType); setSure(false); }} aria-label="Pull type">
          <option value="Hard">Hard pull</option>
          <option value="Soft">Soft pull</option>
        </select>
        <select className="input" style={{ flex: "0 1 210px" }} value={consent} onChange={(e) => { setConsent(e.target.value as typeof consent); setSure(false); }} aria-label="How the borrower authorized it">
          <option value="Electronic">Authorized electronically</option>
          <option value="Written">Authorized in writing</option>
          <option value="Verbal">Authorized verbally</option>
        </select>
        {sure ? (
          <>
            <button type="button" className="btn primary" disabled={job.busy} onClick={() => { setSure(false); job.go(() => pullCredit(loanRef, pullType, consent)); }}>Yes, the borrower authorized it: pull {pullType.toLowerCase()} credit</button>
            <button type="button" className="btn" onClick={() => setSure(false)}>Cancel</button>
          </>
        ) : <button type="button" className="btn primary" disabled={job.busy} onClick={() => setSure(true)}>Pull credit</button>}
      </div>
      <Msg m={job.msg} />
      <span className="small muted">Factual Data, all three bureaus, every borrower on the loan. A hard pull shows on the borrower&apos;s credit report.</span>
    </div>
  );
}

export function AusBox({ d, autoStart }: { d: WorkData; autoStart?: number }) {
  const loanRef = `v-${d.vestaId}`;
  const job = useJob(loanRef, "aus");
  const [engine, setEngine] = useState(AUS_ENGINES[0].value);
  // "Do it" on the task row runs DU right away.
  useEffect(() => {
    if (autoStart) job.go(() => runAus(loanRef, AUS_ENGINES[0].value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStart]);
  return (
    <div className="stack" style={{ gap: 6 }}>
      <div className="btn-row" style={{ alignItems: "center" }}>
        <select className="input" style={{ flex: "0 1 180px" }} value={engine} onChange={(e) => setEngine(e.target.value)} aria-label="AUS engine">
          {AUS_ENGINES.map((e) => <option key={e.value} value={e.value}>{e.label}</option>)}
        </select>
        <button type="button" className="btn primary" disabled={job.busy} onClick={() => job.go(() => runAus(loanRef, engine))}>Submit to {AUS_ENGINES.find((e) => e.value === engine)?.label}</button>
      </div>
      <Msg m={job.msg} />
      <span className="small muted">AUS needs credit pulled first, plus the borrower&apos;s date of birth and whether they&apos;ll live in the home.</span>
    </div>
  );
}

/** Title, escrow, closing agent or insurance: pick the company from Vesta's contact list and add it to the loan. */
export function ContactBox({ loanRef, templateId, label }: { loanRef: string; templateId: string; label: string }) {
  const { pending, msg, run } = useAct();
  const [list, setList] = useState<ContactList | null>(null);
  const [q, setQ] = useState("");
  const [pick, setPick] = useState("");
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let live = true;
    listContactsAction(loanRef, templateId).then((r) => live && setList(r));
    return () => {
      live = false;
    };
  }, [loanRef, templateId, reload]);
  if (!list) return <span className="small muted">Loading Vesta&apos;s contact list…</span>;
  if (!list.ok) return <span className="small" style={{ color: "#A3261B" }}>{list.error}</span>;
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = list.options.filter((o) => words.every((w) => `${o.company} ${o.person} ${o.place}`.toLowerCase().includes(w))).slice(0, 200);
  return (
    <div className="stack" style={{ gap: 6 }}>
      <span className="small">
        <span className="muted">On the loan now:</span>{" "}
        {list.onLoan.length ? list.onLoan.map((c) => [c.company, c.person].filter(Boolean).join(", ")).join("; ") : `no ${label} yet`}
      </span>
      <div className="btn-row" style={{ alignItems: "center" }}>
        <input className="input" style={{ flex: "0 1 220px" }} placeholder="Search company, person or city" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search the contact list" />
        <select className="input" style={{ flex: "1 1 320px" }} value={pick} onChange={(e) => setPick(e.target.value)} aria-label={`Pick the ${label}`}>
          <option value="">{shown.length ? `Pick the ${label} (${shown.length}${shown.length === 200 ? "+" : ""})` : "No match in Vesta's contact list"}</option>
          {shown.map((o) => <option key={o.id} value={o.id}>{o.company}{o.person && o.person !== o.company ? ` · ${o.person}` : ""}{o.place ? ` · ${o.place}` : ""}</option>)}
        </select>
        <button type="button" className="btn primary" disabled={pending || !pick} onClick={() => run(() => addContactAction(loanRef, templateId, pick), () => { setPick(""); setReload((n) => n + 1); })}>Add to the Vesta loan</button>
      </div>
      <Msg m={msg} />
      <span className="small muted">Companies come from Vesta&apos;s contact list (Admin, File contacts). A new company has to be added there first.</span>
    </div>
  );
}

/** Loan Estimate: DocMagic builds the package, a person checks it, then sends it to the borrower. */
export function DisclosureBox({ loanRef, templateId, packages }: { loanRef: string; templateId: string; packages: string[] }) {
  const preview = useJob(loanRef, "disclosure-preview");
  const send = useJob(loanRef, "disclosure-send");
  const [pkg, setPkg] = useState(packages[0] ?? "");
  const [sure, setSure] = useState(false);
  const ready = preview.finished?.ok ? preview.finished.jobId : null;
  return (
    <div className="stack" style={{ gap: 6 }}>
      <div className="btn-row" style={{ alignItems: "center" }}>
        <select className="input" style={{ flex: "0 1 200px" }} value={pkg} onChange={(e) => { setPkg(e.target.value); setSure(false); }} aria-label="Disclosure package">
          {packages.map((p) => <option key={p} value={p}>{p === "Predisclosure" ? "Initial disclosures (LE package)" : p === "LoanEstimate" ? "Loan Estimate only" : p}</option>)}
        </select>
        <button type="button" className="btn" disabled={preview.busy || send.busy} onClick={() => { setSure(false); preview.go(() => previewDisclosureAction(loanRef, templateId, pkg)); }}>1. Preview</button>
        {ready ? <a className="btn" href={`/api/disclosure-preview?loan=${encodeURIComponent(loanRef)}&job=${encodeURIComponent(ready)}`} target="_blank" rel="noreferrer">Open the preview</a> : null}
        {sure ? (
          <>
            <button type="button" className="btn primary" disabled={send.busy} onClick={() => { setSure(false); send.go(() => sendDisclosureAction(loanRef, templateId, pkg, ready)); }}>Yes, send it to the borrower now</button>
            <button type="button" className="btn" onClick={() => setSure(false)}>Cancel</button>
          </>
        ) : <button type="button" className="btn primary" disabled={send.busy || preview.busy} onClick={() => setSure(true)}>2. Send to borrower</button>}
      </div>
      <Msg m={preview.msg} />
      <Msg m={send.msg} />
      <span className="small muted">Goes out through DocMagic. Sending reaches the borrower, so it always takes your click. The task closes when DocMagic confirms the send.</span>
    </div>
  );
}
