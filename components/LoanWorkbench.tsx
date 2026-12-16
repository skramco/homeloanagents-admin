"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { ComputedTask } from "@/lib/tasks/engine";
import { CLEARED, STATUS_LABEL, dueText } from "@/lib/tasks/engine";
import { phaseOwner } from "@/lib/tasks/stages";
import { ALWAYS_RULE, TASK_ACTIONS, canAlways } from "@/lib/tasks/task-kinds";
import type { WelcomeRow } from "@/lib/welcome-run";
import { finishStageForTestAction, signOffTask } from "@/app/(app)/task-actions";
import { signoffRoles } from "@/lib/tasks/engine";
import { OUTSIDE_ROLES, ROLE_PEOPLE } from "@/lib/tasks/people";
import { botCheckAction, doTaskAction, doneWithNoteAction, recordOutsideDeliveryAction, saveProofAction, setAlwaysAction, skipWithNoteAction, type OutsideMethod } from "@/app/(app)/do-actions";
import type { BotCheck } from "@/lib/tasks/bot-check";
import { stepsFor } from "@/lib/tasks/task-steps";
import { PACKAGE_OF, PROOF, packageItems } from "@/lib/tasks/vesta-proof";
import { BOT_BY_ID, ROLE_LABEL } from "@/lib/tasks/map";
import type { Draft } from "@/lib/drafts";
import { LoanDraftCard, type SendInfo } from "./DraftQueue";
import { runPricingAction } from "@/app/(app)/welcome-actions";
import { FactsPanel, TaskDetail, TONE, StateDetails, type LoanTasksProps } from "./tasks/LoanTasks";
import { Application, AssetOrderBox, AusBox, ContactBox, IncomeOrderBox, MiBox, CreditBox, DisclosureBox, EconsentBox, Income, SCOPES, Section, Stage, type WorkLoanProps } from "./WorkLoan";
import { WelcomeCard } from "./WelcomeBoard";
import { WriteIt } from "./WriteIt";

type Msg = { ok: boolean; text: string } | null;
type Res = { ok: true; note?: string } | { ok: false; error: string } | { ok: boolean; message: string };

const fmt = (iso: string | null | undefined) => (iso ? new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) : "");

/** Open tasks a person can act on first, then the rest; soonest due first within each. */
const RANK: Record<string, number> = { needs_human: 0, ready: 1, in_progress: 2, waiting_on_borrower: 3, waiting_on_third_party: 3, not_started: 4, blocked: 5 };
const order = (a: ComputedTask, b: ComputedTask) => (RANK[a.status] ?? 9) - (RANK[b.status] ?? 9) || (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999");

function useRun() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<Msg>(null);
  const run = (fn: () => Promise<Res>, after?: () => void) =>
    start(async () => {
      const r = await fn();
      const ok = r.ok;
      const text = "message" in r ? r.message : r.ok ? ("note" in r && r.note) || "Done." : (r as { error: string }).error;
      setMsg({ ok, text });
      if (ok) after?.();
      router.refresh();
    });
  return { pending, msg, run, setMsg };
}

const Note = ({ m }: { m: Msg }) => (m ? <span className="small" style={{ color: m.ok ? "var(--emerald-800)" : "#A3261B" }}>{m.text}</span> : null);

/**
 * The loan page: what's next, this stage's tasks in order, and moving the loan on. Each task has
 * "Do it" (a bot or this page does it now), "I did it", and "Always" where a bot may do it every time.
 */
export function LoanWorkbench({ p, work, pricing, drafts = [], send = null, loanName = "this loan" }: { p: LoanTasksProps; loanName?: string; work: WorkLoanProps | null; pricing: WelcomeRow | null; drafts?: Draft[]; send?: SendInfo | null }) {
  const owner = phaseOwner();
  const current = p.currentStage >= 0 ? p.currentStage : 0;
  const [view, setView] = useState(current);
  const [openId, setOpenId] = useState<string | null>(null);
  const [ausGo, setAusGo] = useState<number | undefined>(undefined);
  // Documents in the initial disclosure package show inside the disclosure task while it's open.
  const byId = new Map(p.tasks.map((x) => [x.t.id, x]));
  const inPackage = (x: ComputedTask) => {
    const parent = PACKAGE_OF[x.t.id] ? byId.get(PACKAGE_OF[x.t.id]) : undefined;
    return Boolean(parent && parent.status !== "not_applicable" && !CLEARED.includes(parent.status));
  };
  const inStage = p.tasks.filter((x) => owner.get(x.t.phase) === view && x.status !== "not_applicable" && !inPackage(x));
  const open = inStage.filter((x) => !CLEARED.includes(x.status)).sort(order);
  const done = inStage.filter((x) => CLEARED.includes(x.status));
  const next = view === current ? open.find((x) => x.status === "needs_human" || x.status === "ready") ?? open[0] ?? null : null;
  const stageName = p.stages[view]?.stage.name ?? "This stage";
  const nextStage = p.stages.slice(current + 1).find((s) => p.stageOptions.some((o) => o.toLowerCase() === s.stage.name.toLowerCase()))?.stage.name ?? p.stageOptions[0];
  const toggle = (id: string) => setOpenId(openId === id ? null : id);
  const bad = p.alerts.filter((a) => a.tone === "attention");
  // Open tasks left behind in stages the loan already passed.
  const behind = p.stages.slice(0, current).map((st, i) => ({ st, i, n: p.tasks.filter((x) => owner.get(x.t.phase) === i && x.status !== "not_applicable" && !CLEARED.includes(x.status)).length })).filter((b) => b.n > 0);

  // Drafted messages waiting to send, by the task whose follow-up they carry.
  const draftFor = (id: string) => drafts.find((d) => d.taskIds?.includes(id)) ?? null;
  const toDraft = (id: string) => document.getElementById(`draft-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  const line = (x: ComputedTask) => (
    <TaskLine
      key={x.t.id}
      x={x}
      p={p}
      draft={draftFor(x.t.id)}
      onDraft={toDraft}
      open={openId === x.t.id}
      onToggle={() => toggle(x.t.id)}
      onOpen={() => setOpenId(x.t.id)}
      onAus={() => {
        setOpenId(x.t.id);
        setAusGo(Date.now());
      }}
    >
      {openId === x.t.id ? <TaskPanel x={x} p={p} work={work} pricing={pricing} ausGo={ausGo} draft={draftFor(x.t.id)} onDraft={toDraft} onClose={() => setOpenId(null)} send={send} loanName={loanName} jump={(id) => { setOpenId(id); setTimeout(() => document.getElementById(`task-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 50); }} /> : null}
    </TaskLine>
  );

  return (
    <div className="stack">
      {p.offPath ? <div className="banner warn">This loan is {p.offPath} in Vesta. Only adverse action, HMDA and record-keeping tasks still matter.</div> : null}
      {!p.saved ? <div className="banner warn">Tasks can&apos;t be saved right now: {p.savedWhy}</div> : null}
      {bad.map((a) => <div key={a.text} className="banner bad">{a.text}</div>)}

      {behind.length && view === current ? (
        <div className="banner warn">
          Still open from earlier stages:{" "}
          {behind.map((b, k) => (
            <span key={b.st.stage.name}>{k ? ", " : ""}<button type="button" className="btn link" style={{ padding: 0, minHeight: 0 }} onClick={() => { setView(b.i); setOpenId(null); }}>{b.n} in {b.st.stage.name}</button></span>
          ))}
        </div>
      ) : null}

      {drafts.length && send ? (
        <section className="card" style={{ gap: 10, borderColor: "#B7791F" }}>
          <div className="btn-row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
            <h2>{drafts.length === 1 ? "1 message" : `${drafts.length} messages`} waiting for you to send</h2>
            <span className="small muted">The bots drafted {drafts.length === 1 ? "this" : "these"} from the loan. Nothing goes out until you approve. Also in the Inbox.</span>
          </div>
          {drafts.map((d) => (
            <div key={d.id} id={`draft-${d.id}`} className="stack" style={{ gap: 4 }}>
              {d.taskIds?.length ? (
                <span className="small muted">
                  For {d.taskIds.map((id, i) => <span key={id}>{i ? ", " : ""}<button type="button" className="btn link" style={{ padding: 0, minHeight: 0 }} onClick={() => setOpenId(id)}>{p.tasks.find((x) => x.t.id === id)?.t.task ?? id}</button></span>)}
                </span>
              ) : null}
              <LoanDraftCard d={d} loanName={loanName} send={send} />
            </div>
          ))}
        </section>
      ) : null}

      <section className="card" style={{ gap: 10, borderColor: "var(--emerald-700)" }}>
        <div className="btn-row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
          <h2>Next step</h2>
          <span className="small muted">In {p.stages[current]?.stage.name ?? p.vestaStageName ?? "Vesta"} · {p.stages[current] ? `${p.stages[current].done} of ${p.stages[current].total} done` : ""}{p.vestaUrl ? <> · <a href={p.vestaUrl} target="_blank" rel="noreferrer">Open in Vesta</a></> : null}</span>
        </div>
        {view !== current ? (
          <span className="muted">You&apos;re looking at {stageName}. <button type="button" className="btn link" onClick={() => setView(current)}>Back to {p.stages[current]?.stage.name}</button></span>
        ) : next ? (
          <div style={{ border: "1px solid var(--line)", borderRadius: 8 }}>{line(next)}</div>
        ) : (
          <span>Everything in {stageName} is done.{nextStage ? ` Move the loan to ${nextStage} below.` : ""}</span>
        )}
      </section>

      <section className="card" style={{ gap: 0, padding: 0 }}>
        <div className="btn-row" style={{ justifyContent: "space-between", alignItems: "center", padding: "12px 16px", borderBottom: "1px solid var(--line)" }}>
          <h2 style={{ margin: 0 }}>{stageName} tasks <span className="small muted" style={{ fontWeight: 400 }}>· {open.length} open · {done.length} done</span></h2>
          <select className="input" style={{ flex: "0 1 220px", minHeight: 36 }} value={view} onChange={(e) => { setView(Number(e.target.value)); setOpenId(null); }} aria-label="Show tasks for stage">
            {p.stages.map((s, i) => (
              <option key={s.stage.name} value={i}>{i === current ? "Now: " : ""}{s.stage.name} ({s.done}/{s.total})</option>
            ))}
          </select>
        </div>
        {open.filter((x) => x.t.id !== next?.t.id).map(line)}
        {!open.length ? <div className="small muted" style={{ padding: "12px 16px" }}>No open tasks in {stageName}.</div> : null}
        {done.length ? (
          <details>
            <summary className="small" style={{ cursor: "pointer", padding: "10px 16px", fontWeight: 600 }}>Done ({done.length})</summary>
            {done.map(line)}
          </details>
        ) : null}
      </section>

      {work && view === current ? <Stage data={work.data} stageName={work.stageName} stageOptions={work.stageOptions} next={nextStage} /> : null}

      {work ? (
        <details className="card">
          <summary style={{ cursor: "pointer", fontWeight: 600 }}>Borrower, property, loan and income</summary>
          <div className="stack" style={{ marginTop: 12 }}>
            <Application d={work.data} send={send} loanName={loanName} />
            {SCOPES.map((s) => <Section key={s.scope} scope={s.scope} title={s.title} d={work.data} />)}
            <Income d={work.data} />
          </div>
        </details>
      ) : null}

      <details className="card">
        <summary style={{ cursor: "pointer", fontWeight: 600 }}>Loan facts the tasks depend on{p.toConfirm.length ? ` (${p.toConfirm.length} to confirm)` : ""}</summary>
        <div className="stack" style={{ marginTop: 12 }}>
          <FactsPanel loanRef={p.loanRef} facts={p.facts} toConfirm={p.toConfirm} />
          {p.state ? <StateDetails s={p.state} /> : null}
          {p.keyDates.length ? (
            <div className="keydates">
              {p.keyDates.map((k) => (
                <div key={k.key} className={`keydate ${k.tone}`} title={k.basis}>
                  <span className="small muted">{k.label}</span>
                  <strong>{fmt(k.date) || "—"}</strong>
                  <span className="keydate-basis">{k.basis}</span>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      </details>

      {p.canTest ? <TestShortcut p={p} stage={view} /> : null}
    </div>
  );
}

function TaskLine({ x, p, open, onToggle, onOpen, onAus, draft, onDraft, children }: { x: ComputedTask; p: LoanTasksProps; open: boolean; onToggle: () => void; onOpen: () => void; onAus: () => void; draft: Draft | null; onDraft: (id: string) => void; children: React.ReactNode }) {
  const t = x.t;
  const a = TASK_ACTIONS[t.id];
  const { pending, msg, run, setMsg } = useRun();
  const [noting, setNoting] = useState(false);
  const [what, setWhat] = useState("");
  const [check, setCheck] = useState<BotCheck | null>(null);
  const [checking, startCheck] = useTransition();
  const botName = BOT_BY_ID.get(t.owner_bot)?.name ?? "The";
  // No button of its own: the task's bot reads the Vesta loan, says what's done or missing, and drafts the note.
  const askBot = () =>
    startCheck(async () => {
      setMsg(null);
      const r = await botCheckAction(p.loanRef, t.id);
      if (!r.ok) return setMsg({ ok: false, text: r.error });
      setCheck(r.check);
      setWhat(r.check.note);
      setNoting(true);
    });
  const cleared = CLEARED.includes(x.status);
  const blockers = [...new Set([...x.blockedBy, ...x.openGatesUpstream])];
  const blocked = blockers.length > 0;
  const always = p.always.includes(t.id);
  // Sign-off: the work is done but the task waits on the person who must sign off (e.g. Mark as MLO).
  const awaiting = x.needsSignoff && !x.signedOff && Boolean(x.doneBy) && !cleared;
  const signers = signoffRoles(t).map((r) => `${ROLE_LABEL[r] ?? r}${ROLE_PEOPLE[r]?.length ? ` (${ROLE_PEOPLE[r].join(" or ")})` : ""}`).join(" or ");
  const signRole = x.row.signoffs.some((s) => s.by === p.viewer) ? null : signoffRoles(t).find((r) => (ROLE_PEOPLE[r] as string[] | undefined)?.includes(p.viewer)) ?? null;
  const outside = signRole ? OUTSIDE_ROLES.has(signRole) : false;
  const [signer, setSigner] = useState("");
  const doIt = () => {
    if (!a) return;
    if (a.kind === "compliance" || a.kind === "delivery") run(() => doTaskAction(p.loanRef, t.id));
    else if (a.kind === "aus") onAus();
    else if (a.kind === "pricing") run(() => runPricingAction(p.loanRef), onOpen);
    else if (open) onToggle();
    else onOpen();
  };
  const proof = PROOF[t.id];
  // Buttons that only open the panel turn into "Close" while it's open (Mark couldn't collapse a task).
  const opensOnly = Boolean(a) && !(a!.kind === "compliance" || a!.kind === "delivery" || a!.kind === "aus" || a!.kind === "pricing");
  const doLabel = a?.kind === "delivery" ? null : a ? a.doIt ?? (a.kind === "application" ? "Fill in" : a.kind === "econsent" ? "Record consent" : a.kind === "credit" ? "Pull credit" : a.kind === "contact" ? `Add ${a.contact?.label ?? "company"}` : a.kind === "disclosure" ? "Preview and send" : a.kind === "income" ? "Order income check" : a.kind === "assets" ? "Order asset check" : a.kind === "mi" ? "Get MI quotes" : "Open") : null;
  return (
    <div id={`task-${t.id}`} className={`task ${open ? "open" : ""}`}>
      <div style={{ display: "grid", gridTemplateColumns: "110px minmax(0, 1fr) auto", gap: 12, alignItems: "center", padding: "10px 16px" }}>
        <span><span className={`pill ${awaiting ? "attention" : TONE[x.status]}`}>{awaiting ? "Needs sign-off" : always && !cleared ? "Bot does it" : STATUS_LABEL[x.status]}</span></span>
        <button type="button" onClick={onToggle} aria-expanded={open} style={{ background: "none", border: 0, padding: 0, textAlign: "left", font: "inherit", color: "var(--text)", cursor: "pointer", minWidth: 0 }}>
          <span style={{ fontWeight: 600 }}><span aria-hidden className="muted" style={{ display: "inline-block", width: 14 }}>{open ? "▾" : "▸"}</span>{t.task}</span>
          <span className="small muted" style={{ display: "block" }}>
            {blocked && !cleared ? `Waiting on ${blockers.join(", ")} · ` : ""}
            {cleared ? (x.completedAt ? `Done ${fmt(x.completedAt)}` : STATUS_LABEL[x.status]) : <span className={x.late ? "late-text" : x.atRisk ? "risk-text" : ""}>{dueText(x)}{x.dueDate ? ` (${fmt(x.dueDate)})` : ""}</span>}
            {awaiting ? <> · <strong>Work done by {x.doneBy!.who}. Waiting on sign-off from {signers}.</strong></> : x.needsSignoff && !x.signedOff && !cleared ? ` · sign-off by ${signers}` : ""}
            {proof && !cleared && !awaiting ? <> · closes when Vesta has <em>{proof.label.toLowerCase()}</em></> : null}
            {draft && !cleared ? <> · <span style={{ color: "#7A4A00", fontWeight: 600 }}>email drafted, waiting to send</span></> : null}
            <span className="mono task-id" style={{ marginLeft: 6 }}>{t.id}</span>
          </span>
        </button>
        <span className="btn-row" style={{ gap: 6, alignItems: "center", justifyContent: "flex-end" }}>
          {awaiting && signRole ? (
            <>
              {outside ? <input className="input" style={{ minHeight: 36, width: 200 }} placeholder={`Name of the ${(ROLE_LABEL[signRole] ?? signRole).toLowerCase()}`} value={signer} onChange={(e) => setSigner(e.target.value)} /> : null}
              <button type="button" className="btn primary" disabled={pending || (outside && !signer.trim())} onClick={() => run(() => signOffTask(p.loanRef, t.id, signer, ""))}>{outside ? `Record ${(ROLE_LABEL[signRole] ?? signRole).toLowerCase()} sign-off` : `Sign off as ${ROLE_LABEL[signRole] ?? signRole}`}</button>
            </>
          ) : awaiting ? <span className="small muted">Waiting on {signers}</span> : null}
          {!cleared && !awaiting && draft ? (
            <button type="button" className="btn primary" onClick={() => onDraft(draft.id)} title="The bot drafted this email. Review it and send it.">Review email</button>
          ) : null}
          {!cleared && !awaiting && !a && !proof ? (
            <button type="button" className="btn primary" disabled={checking || pending} title={`The ${botName} bot reads the Vesta loan, tells you what's done or missing, and drafts the note. Nothing changes until you save it.`} onClick={askBot}>{checking ? <><span className="spinner" aria-hidden /> Checking Vesta…</> : "Ask the bot"}</button>
          ) : null}
          {!cleared && !awaiting && proof?.writable && !a ? (
            <button type="button" className="btn primary" disabled={pending || blocked} title={blocked ? `Waiting on ${blockers.join(", ")}` : `Fill in ${proof.label.toLowerCase()}; it saves to Vesta and the task closes`} onClick={open ? onToggle : onOpen}>{open ? "Close" : "Fill in"}</button>
          ) : null}
          {!cleared && !awaiting && doLabel ? (
            <button type="button" className="btn primary" disabled={pending || (blocked && a?.kind !== "application")} title={blocked ? `Waiting on ${blockers.join(", ")}` : a?.doIt ? "A bot does it now" : "Opens what this needs"} onClick={doIt}>{opensOnly && open ? "Close" : a?.doIt ? `Do it: ${doLabel}` : doLabel}</button>
          ) : null}
          {!cleared && !awaiting && !a?.selfCompletes && !proof ? (
            <button type="button" className="btn" disabled={pending || blocked} aria-expanded={noting} title={blocked ? `Waiting on ${blockers.join(", ")}` : "Writes what you did as a note on the Vesta loan, then closes the task"} onClick={() => setNoting(!noting)}>Done</button>
          ) : null}
          {!cleared && !awaiting && a?.canSkip ? (
            <button type="button" className="btn" disabled={pending} title="Closes the task with a note on the Vesta loan" onClick={() => run(() => skipWithNoteAction(p.loanRef, t.id, `${a.canSkip}${p.program ? ` (${p.program})` : ""}`))}>{a.canSkip}</button>
          ) : null}
          {canAlways(t.id) ? <AlwaysSwitch id={t.id} p={p} on={always} /> : null}
        </span>
      </div>
      {check && !cleared ? <CheckResult c={check} bot={botName} onClose={() => setCheck(null)} /> : null}
      {noting && !cleared && !awaiting ? (
        <div className="btn-row" style={{ alignItems: "center", padding: "0 16px 10px" }}>
          <textarea className="input" rows={2} style={{ flex: "1 1 360px" }} autoFocus placeholder={`What did you do or check? Proof: ${t.output}`} value={what} onChange={(e) => setWhat(e.target.value)} />
          <WriteIt loanRef={p.loanRef} about={{ templateId: t.id }} text={what} onText={setWhat} />
          <button type="button" className="btn primary" disabled={pending || !what.trim() || /\[[^\]]+\]/.test(what)} title={/\[[^\]]+\]/.test(what) ? "Fill in the [blanks] first" : undefined} onClick={() => run(() => doneWithNoteAction(p.loanRef, t.id, what), () => { setNoting(false); setWhat(""); setCheck(null); })}>{x.needsSignoff && !x.signedOff && signRole && !outside ? `Save note in Vesta, sign off as ${ROLE_LABEL[signRole] ?? signRole} and close` : "Save note in Vesta and close"}</button>
          <span className="small muted">Goes on the Vesta loan as a note. The task closes only if Vesta saves it{x.needsSignoff && !x.signedOff && !(signRole && !outside) ? `, and then waits on sign-off from ${signers}` : ""}.</span>
        </div>
      ) : null}
      {msg ? <div style={{ padding: "0 16px 8px" }}><Note m={msg} /></div> : null}
      {children}
    </div>
  );
}

/** What the bot found on the Vesta loan for a task with no button of its own. */
function CheckResult({ c, bot, onClose }: { c: BotCheck; bot: string; onClose: () => void }) {
  const head = c.status === "done" ? "Looks done in Vesta" : c.status === "not_done" ? "Not done yet" : "The bot can't tell from Vesta";
  return (
    <div className="stack" style={{ gap: 4, margin: "0 16px 10px", padding: "10px 12px", borderRadius: 8, background: c.status === "done" ? "var(--mint-50, #EEFBF4)" : "#FFF8EC", border: "1px solid var(--line)" }}>
      <span className="small"><strong>{bot} bot: {head}.</strong> {c.status === "done" ? "Check the note below and save it to close the task." : c.next ?? ""} <button type="button" className="btn link" style={{ padding: 0, minHeight: 0 }} onClick={onClose}>Hide</button></span>
      {c.found.length ? <span className="small"><span className="muted">{c.status === "done" ? "Found:" : "Related on the loan:"}</span> {c.found.join(" · ")}</span> : null}
      {c.missing.length ? <span className="small"><span className="muted">Still needed:</span> {c.missing.join(" · ")}</span> : null}
      {c.status === "done" && c.next ? <span className="small muted">{c.next}</span> : null}
      {c.why ? <span className="small muted">{c.why}</span> : null}
    </div>
  );
}

function AlwaysSwitch({ id, p, on }: { id: string; p: LoanTasksProps; on: boolean }) {
  const { pending, msg, run } = useRun();
  const why = !p.canSetAlways ? "Only Mark or Lorinn can switch this." : !on ? p.alwaysBlocked[id] : null;
  return (
    <span className="cell-col" style={{ alignItems: "flex-end", gap: 2 }}>
      <label className="small" title={why ?? ALWAYS_RULE} style={{ display: "flex", alignItems: "center", gap: 6, cursor: p.canSetAlways ? "pointer" : "default", whiteSpace: "nowrap" }}>
        <input type="checkbox" checked={on} disabled={pending || !p.canSetAlways} onChange={(e) => run(() => setAlwaysAction(id, e.target.checked))} />
        Always
      </label>
      {msg && !msg.ok ? <Note m={msg} /> : null}
    </span>
  );
}

/** What opens under a task: only what it needs, then the details and the less common options. */
function TaskPanel({ x, p, work, pricing, ausGo, jump, draft, onDraft, onClose, send, loanName }: { x: ComputedTask; p: LoanTasksProps; work: WorkLoanProps | null; pricing: WelcomeRow | null; ausGo?: number; jump: (id: string) => void; draft: Draft | null; onDraft: (id: string) => void; onClose: () => void; send: SendInfo | null; loanName: string }) {
  const a = TASK_ACTIONS[x.t.id];
  const steps = stepsFor(x.t.id);
  const proof = PROOF[x.t.id];
  const items = packageItems(x.t.id).map((id) => p.tasks.find((y) => y.t.id === id)).filter((y): y is ComputedTask => Boolean(y && y.status !== "not_applicable"));
  const d = work?.data;
  let body: React.ReactNode = null;
  if (a && d) {
    if (a.kind === "application") body = (
      <div className="stack">
        <Application d={d} send={send} loanName={loanName} />
        {SCOPES.map((s) => <Section key={s.scope} scope={s.scope} title={s.title} d={d} />)}
        <Income d={d} />
      </div>
    );
    if (a.kind === "econsent") body = <EconsentBox d={d} />;
    if (a.kind === "credit") body = <CreditBox d={d} />;
    if (a.kind === "aus") body = <AusBox d={d} autoStart={ausGo} />;
    if (a.kind === "contact" && a.contact) body = <ContactBox loanRef={p.loanRef} templateId={x.t.id} label={a.contact.label} />;
    if (a.kind === "disclosure" && a.packages) {
      const wait = [...new Set([...x.blockedBy, ...x.openGatesUpstream])];
      body = wait.length ? <span className="small muted">Disclosures unlock once {wait.join(", ")} {wait.length > 1 ? "are" : "is"} done (fees and the compliance test come first).</span> : <DisclosureBox loanRef={p.loanRef} templateId={x.t.id} packages={a.packages} />;
    }
    if (a.kind === "income") body = <IncomeOrderBox d={d} vendors={a.vendors ?? []} />;
    if (a.kind === "assets") body = <AssetOrderBox d={d} vendors={a.vendors ?? []} />;
    if (a.kind === "mi") body = <MiBox d={d} vendors={a.vendors ?? []} />;
    if (a.kind === "delivery" && a.delivery && !CLEARED.includes(x.status)) body = <OutsideDelivery loanRef={p.loanRef} templateId={x.t.id} label={a.delivery.label} />;
    if (a.kind === "pricing") body = pricing ? <WelcomeCard row={pricing} isMark={p.isMark} /> : <span className="small muted">Pricing works once the loan is in Vesta with the borrower&apos;s details.</span>;
  }
  return (
    <div className="task-detail">
      <div className="stack" style={{ gap: 4 }}>
        <span className="section-label">Steps to complete</span>
        <ol className="small" style={{ margin: 0, paddingLeft: 20, lineHeight: 1.5 }}>
          {steps.map((s) => <li key={s}>{s}</li>)}
        </ol>
      </div>
      {draft ? (
        <div className="btn-row small" style={{ alignItems: "center" }}>
          <span>The bot drafted an email for this task: <strong>{draft.subject}</strong>.</span>
          <button type="button" className="btn" onClick={() => onDraft(draft.id)}>Review and send</button>
        </div>
      ) : null}
      {items.length ? (
        <div className="stack" style={{ gap: 2 }}>
          <span className="section-label">In this package</span>
          {items.map((y) => (
            <span key={y.t.id} className="small">
              {CLEARED.includes(y.status) ? "✓" : "○"} {y.t.task} <span className="muted">· {CLEARED.includes(y.status) ? (y.evidence ? `Vesta: sent ${fmt(y.evidence.date)}` : "done") : PROOF[y.t.id] ? "closes when Vesta records it" : "confirm with Done after it goes out"}</span> <span className="mono task-id">{y.t.id}</span>
            </span>
          ))}
        </div>
      ) : null}
      {proof && !CLEARED.includes(x.status) ? <ProofBox x={x} p={p} /> : null}
      {body}
      {x.t.output ? <span className="small"><span className="muted">Done means:</span> {x.t.output}</span> : null}
      {canAlways(x.t.id) ? <span className="small muted">{ALWAYS_RULE}</span> : null}
      <details>
        <summary className="small" style={{ cursor: "pointer" }}>Details, sign-off and other options</summary>
        <TaskDetail x={x} loanRef={p.loanRef} events={p.events.filter((e) => e.template_id === x.t.id)} canWrite={p.saved} jump={jump} />
      </details>
      <div><button type="button" className="btn link" style={{ padding: 0, minHeight: 0 }} onClick={() => { onClose(); setTimeout(() => document.getElementById(`task-${x.t.id}`)?.scrollIntoView({ block: "nearest" }), 30); }}>▴ Collapse</button></div>
    </div>
  );
}

/** The task's Vesta field: filled here, it saves to Vesta and the task closes from Vesta's value. */
function ProofBox({ x, p }: { x: ComputedTask; p: LoanTasksProps }) {
  const f = PROOF[x.t.id];
  const { pending, msg, run } = useRun();
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const blockers = [...new Set([...x.blockedBy, ...x.openGatesUpstream])];
  if (!f.writable) return <span className="small"><span className="muted">Closes when Vesta records</span> <strong>{f.label}</strong>. <span className="muted">Vesta fills it when the work is done there.</span></span>;
  return (
    <div className="btn-row" style={{ alignItems: "center" }}>
      <label className="small" style={{ display: "flex", gap: 8, alignItems: "center" }}><strong>{f.label}</strong>
        <input className="input" type="date" style={{ width: 170 }} value={date} onChange={(e) => setDate(e.target.value)} />
      </label>
      <button type="button" className="btn primary" disabled={pending || !p.saved || blockers.length > 0} title={blockers.length ? `Waiting on ${blockers.join(", ")}` : undefined} onClick={() => run(() => saveProofAction(p.loanRef, x.t.id, date))}>Save to Vesta</button>
      <span className="small muted">Writes it on the Vesta loan; the task closes from Vesta&apos;s value.</span>
      <Note m={msg} />
    </div>
  );
}

/** A delivery made outside Vesta (mailed, handed over, emailed by hand): recorded on the Vesta loan, then the task closes. */
function OutsideDelivery({ loanRef, templateId, label }: { loanRef: string; templateId: string; label: string }) {
  const { pending, msg, run } = useRun();
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [method, setMethod] = useState<OutsideMethod>("Mail");
  const [received, setReceived] = useState(false);
  if (!open) return <div><button type="button" className="btn link" style={{ padding: 0 }} onClick={() => setOpen(true)}>Sent outside Vesta? Record the delivery</button></div>;
  return (
    <div className="stack" style={{ gap: 6 }}>
      <span className="small muted">Records the {label} as delivered on the Vesta loan (a Vesta delivery record plus a note), then closes the task.</span>
      <div className="btn-row" style={{ alignItems: "center" }}>
        <select className="input" style={{ flex: "0 1 180px" }} value={method} onChange={(e) => setMethod(e.target.value as OutsideMethod)} aria-label="How it went out">
          <option value="Mail">Mailed</option>
          <option value="InPerson">Handed over in person</option>
          <option value="Electronic">Emailed outside Vesta</option>
        </select>
        <input className="input" type="date" style={{ flex: "0 1 170px" }} value={date} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setDate(e.target.value)} aria-label="Date it went out" />
        <label className="small" style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={received} onChange={(e) => setReceived(e.target.checked)} /> Borrower confirmed receipt</label>
        <button type="button" className="btn primary" disabled={pending} onClick={() => run(() => recordOutsideDeliveryAction(loanRef, templateId, date, method, received))}>Record in Vesta and close</button>
        <button type="button" className="btn link" onClick={() => setOpen(false)}>Cancel</button>
      </div>
      <Note m={msg} />
    </div>
  );
}

function TestShortcut({ p, stage }: { p: LoanTasksProps; stage: number }) {
  const { pending, msg, run } = useRun();
  const st = p.stages[stage];
  if (!st || st.total <= st.done) return null;
  return (
    <div className="btn-row small" style={{ alignItems: "center" }}>
      <span className="pill attention">BETA test</span>
      <button type="button" className="btn link" disabled={pending} onClick={() => run(() => finishStageForTestAction(p.loanRef, stage))}>Mark all {st.total - st.done} open {st.stage.name} tasks done</button>
      <Note m={msg} />
    </div>
  );
}

