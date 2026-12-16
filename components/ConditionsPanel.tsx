"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { ConditionCard, VestaNote } from "@/lib/vesta/loan";
import { addVestaNoteAction } from "@/app/(app)/do-actions";
import { WriteIt } from "./WriteIt";

const when = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
const words = (s: string | null | undefined) => (s ? s.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase()) : "");

function tone(c: ConditionCard): { label: string; cls: string } {
  if (c.cancelled) return { label: "Cancelled", cls: "pill muted" };
  if (/^(Approved|ManuallyCompleted|AutomaticallyCompleted|Completed)$/i.test(c.conditionStatus ?? "") || /^(Completed|Approved)$/i.test(c.vestaStatus)) return { label: "Cleared", cls: "pill ok" };
  if (/ReadyToApprove/i.test(c.conditionStatus ?? "")) return { label: "Ready to approve", cls: "pill info" };
  return { label: "Open", cls: "pill waiting" };
}

/** Every Vesta condition on the loan with all its detail, and a note box that writes to Vesta. */
export function ConditionsPanel({ loanRef, cards, notes, vestaUrl }: { loanRef: string; cards: ConditionCard[]; notes: VestaNote[]; vestaUrl: string | null }) {
  const [showCancelled, setShowCancelled] = useState(false);
  const [timing, setTiming] = useState("");
  const live = cards.filter((c) => !c.cancelled);
  const cancelled = cards.filter((c) => c.cancelled);
  const timings = [...new Set(live.map((c) => c.timing).filter(Boolean))];
  const shown = (showCancelled ? cards : live).filter((c) => !timing || c.timing === timing);
  const open = live.filter((c) => tone(c).label === "Open").length;
  const loanNotes = notes.filter((n) => !n.conditionId && !n.taskId);
  return (
    <div className="stack">
      <section className="card" style={{ gap: 10 }}>
        <div className="btn-row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
          <h2>Conditions from Vesta</h2>
          <span className="small muted">{open} open · {live.length - open} cleared or ready · {cancelled.length} cancelled{vestaUrl ? <> · <a href={vestaUrl} target="_blank" rel="noreferrer">Open in Vesta</a></> : null}</span>
        </div>
        <div className="btn-row" style={{ alignItems: "center" }}>
          <button type="button" className="chip sm" aria-pressed={!timing} onClick={() => setTiming("")}>All timings</button>
          {timings.map((t) => <button key={t} type="button" className="chip sm" aria-pressed={timing === t} onClick={() => setTiming(t)}>{words(t)}</button>)}
          {cancelled.length ? <label className="small" style={{ display: "flex", gap: 6, alignItems: "center", marginLeft: "auto" }}><input type="checkbox" checked={showCancelled} onChange={(e) => setShowCancelled(e.target.checked)} /> Show cancelled</label> : null}
        </div>
      </section>
      {shown.map((c) => <Card key={c.id} c={c} loanRef={loanRef} />)}
      {!shown.length ? <div className="card muted">No conditions here.</div> : null}
      <section className="card" style={{ gap: 8 }}>
        <h2>Notes on the Vesta loan <span className="small muted" style={{ fontWeight: 400 }}>· {loanNotes.length}</span></h2>
        <NoteBox loanRef={loanRef} />
        {loanNotes.map((n) => <NoteLine key={n.id} n={n} />)}
      </section>
    </div>
  );
}

function NoteLine({ n }: { n: VestaNote }) {
  return (
    <div className="small" style={{ borderTop: "1px solid var(--line)", paddingTop: 6 }}>
      <span className="muted">{when(n.at)}{n.by && n.by !== "api" ? ` · ${n.by}` : ""}</span>
      <div style={{ whiteSpace: "pre-wrap" }}>{n.text}</div>
    </div>
  );
}

function Card({ c, loanRef }: { c: ConditionCard; loanRef: string }) {
  const t = tone(c);
  const facts: [string, string][] = [
    ["Timing", words(c.timing)],
    ["Category", words(c.category)],
    ["Severity", words(c.severity)],
    ["Source", words(c.source)],
    ["Type", words(c.type)],
    ["For", c.forWhom ?? ""],
    ["Group", c.objective ?? ""],
    ["Responsible", c.atFault.join(", ")],
    ["Open since", when(c.readySince)],
    ["Cleared", c.completedAt ? `${when(c.completedAt)}${c.completedBy ? ` by ${c.completedBy}` : ""}` : ""],
    ["Vesta status", [words(c.vestaStatus), words(c.conditionStatus)].filter(Boolean).join(" · ")],
  ];
  return (
    <section className="card" style={{ gap: 10, opacity: c.cancelled ? 0.65 : 1 }}>
      <div className="btn-row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
        <strong style={{ fontSize: 15 }}>{c.name}</strong>
        <span className={t.cls}>{t.label}</span>
      </div>
      <div className="detail-grid">
        {facts.filter(([, v]) => v).map(([k, v]) => (
          <div key={k} className="fact"><span className="small muted">{k}</span><span className="small">{v}</span></div>
        ))}
      </div>
      {c.instructions ? <div className="small"><span className="muted">Instructions for us:</span> <span style={{ whiteSpace: "pre-wrap" }}>{c.instructions}</span></div> : null}
      {c.borrowerMessage ? <div className="small"><span className="muted">What the borrower sees:</span> <span style={{ whiteSpace: "pre-wrap" }}>{c.borrowerMessage}</span></div> : null}
      {c.requiredDocs.length ? (
        <div className="btn-row small" style={{ alignItems: "center" }}>
          <span className="muted">Documents needed:</span>
          {c.requiredDocs.map((d) => <span key={d} className="pill muted">{d}</span>)}
        </div>
      ) : null}
      <div className="btn-row small" style={{ alignItems: "center" }}>
        <span className="muted">Documents attached:</span>
        {c.attachedDocs.length ? c.attachedDocs.map((d, i) => <span key={i} className={d.status === "Accepted" ? "pill ok" : "pill info"}>{d.name}{d.uploaded ? ` · ${d.uploaded}` : ""}{d.status ? ` · ${d.status}` : ""}</span>) : <span>None yet</span>}
      </div>
      {c.link ? <a className="small" href={c.link.url} target="_blank" rel="noreferrer">{c.link.name}</a> : null}
      {c.cancelled && c.cancelReason ? <span className="small muted">Cancelled: {words(c.cancelReason)}</span> : null}
      {c.notes.length ? <div className="stack" style={{ gap: 4 }}>{c.notes.map((n) => <NoteLine key={n.id} n={n} />)}</div> : null}
      {!c.cancelled ? <NoteBox loanRef={loanRef} conditionId={c.id} taskId={c.taskId} about={{ conditionName: c.name, instructions: c.instructions ?? undefined, docs: [...c.requiredDocs.map((d) => `needed ${d}`), ...c.attachedDocs.map((d) => `attached ${d.name} (${d.status})`)] }} /> : null}
    </section>
  );
}

function NoteBox({ loanRef, conditionId, taskId, about }: { loanRef: string; conditionId?: string; taskId?: string | null; about?: Parameters<typeof WriteIt>[0]["about"] }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <div className="btn-row" style={{ alignItems: "center" }}>
      <input className="input" style={{ flex: "1 1 320px" }} placeholder={conditionId ? "Add a note to this condition in Vesta" : "Add a note to the loan in Vesta"} value={text} onChange={(e) => setText(e.target.value)} />
      {about ? <WriteIt loanRef={loanRef} about={about} text={text} onText={setText} /> : null}
      <button
        type="button"
        className="btn"
        disabled={pending || !text.trim()}
        onClick={() =>
          start(async () => {
            const r = await addVestaNoteAction(loanRef, text, conditionId ?? null, taskId ?? null);
            setMsg(r.ok ? { ok: true, text: r.note } : { ok: false, text: r.error });
            if (r.ok) {
              setText("");
              router.refresh();
            }
          })
        }
      >
        Save note to Vesta
      </button>
      {msg ? <span className="small" style={{ color: msg.ok ? "var(--emerald-800)" : "#A3261B" }}>{msg.text}</span> : null}
    </div>
  );
}
