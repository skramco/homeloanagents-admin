"use client";

import Link from "next/link";
import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { Draft } from "@/lib/drafts";
import { approveBatch, submitReview } from "@/app/(app)/review-actions";
import { REJECT_CATEGORIES } from "@/lib/review-categories";

/** A stable shuffle for the day, so everyone checking this batch sees the same sample. */
function pickSample(ds: Draft[], n: number): Draft[] {
  const h = (s: string) => {
    let x = 2166136261;
    for (let i = 0; i < s.length; i++) x = Math.imul(x ^ s.charCodeAt(i), 16777619);
    return x >>> 0;
  };
  return [...ds].sort((a, b) => h(a.id) - h(b.id)).slice(0, n);
}

/** About the square root of the batch, at least 3: 9 of 212, 5 of 50. */
export const sampleSize = (n: number) => Math.min(n, Math.max(3, Math.ceil(Math.sqrt(n) * 0.6)));

type SampleState = "todo" | "ok" | "wrong";

export function BatchReview({ type, drafts, loanNames, sendEnabled, allowed, policyNote }: { type: string; drafts: Draft[]; loanNames: Record<string, string>; sendEnabled: boolean; allowed: boolean; policyNote: string | null }) {
  const router = useRouter();
  const clean = useMemo(() => drafts.filter((d) => d.monitor === "passed"), [drafts]);
  const held = drafts.length - clean.length;
  const sample = useMemo(() => pickSample(clean, sampleSize(clean.length)), [clean]);
  const [state, setState] = useState<Record<string, SampleState>>({});
  const [idx, setIdx] = useState(0);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(sample[0]?.body ?? "");
  const [wrong, setWrong] = useState(false);
  const [category, setCategory] = useState<string>(REJECT_CATEGORIES[0]);
  const [reason, setReason] = useState("");
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);

  const cur = sample[idx];
  const checked = sample.filter((d) => state[d.id] === "ok").length;
  const failed = sample.some((d) => state[d.id] === "wrong");
  const done = checked === sample.length && !failed;
  const rest = clean.filter((d) => !sample.some((s) => s.id === d.id));

  const goNext = () => {
    const next = idx + 1;
    setIdx(next);
    setText(sample[next]?.body ?? "");
    setEditing(false);
    setWrong(false);
    setReason("");
  };

  const decide = (ok: boolean) =>
    start(async () => {
      if (!cur) return;
      const edited = text.trim() !== cur.body.trim();
      const r = ok
        ? await submitReview(cur, edited ? "edited" : "approved", text, undefined, { mode: "sample" })
        : await submitReview(cur, "rejected", cur.body, reason || category, { mode: "sample", category });
      if (!r.ok) return setMsg(r.error);
      setMsg(r.note ?? null);
      // A sample that needed an edit is sent as edited, but the bot wasn't right, so the batch goes back to one-by-one.
      setState((s) => ({ ...s, [cur.id]: ok && !edited ? "ok" : "wrong" }));
      if (ok && !edited) goNext();
    });

  const sendRest = () =>
    start(async () => {
      let approved = 0;
      let sent = 0;
      const notes: string[] = [];
      for (let i = 0; i < rest.length; i += 25) {
        setProgress(`Approving ${Math.min(i + 25, rest.length)} of ${rest.length}…`);
        const r = await approveBatch(rest.slice(i, i + 25), sample.map((d) => d.id));
        if (!r.ok) {
          setProgress(null);
          setMsg(r.error);
          return;
        }
        approved += r.approved;
        sent += r.sent;
        notes.push(...r.notes);
      }
      setProgress(null);
      setMsg(`Approved ${approved}${sendEnabled ? `, sent ${sent}` : " (sending is off, so nothing went out)"}.${notes.length ? ` ${Array.from(new Set(notes)).slice(0, 3).join(" · ")}` : ""}`);
      router.refresh();
    });

  if (!allowed) {
    return (
      <section className="card">
        <h2>{type}: one by one</h2>
        <span className="muted small">{policyNote ?? "This message type isn't on batch review."} <Link href="/inbox?tab=send">Open the one-by-one queue</Link></span>
      </section>
    );
  }

  if (!clean.length) {
    return (
      <section className="card">
        <h2>{type}: nothing to batch</h2>
        <span className="muted small">{held ? `${held} need one-by-one review. ` : ""}<Link href="/inbox?tab=send">Open the one-by-one queue</Link></span>
      </section>
    );
  }

  return (
    <section className="card" style={{ gap: 12 }} aria-label={`Batch review: ${type}`}>
      <div className="btn-row" style={{ justifyContent: "space-between", alignItems: "center" }}>
        <h2>Batch: {type.toLowerCase()}s</h2>
        <span className="pill ok">Spot-check {sample.length}, approve the rest</span>
      </div>
      <span className="small muted">
        {drafts.length} drafted today. {clean.length} passed the Compliance monitor{held ? `; ${held} with pricing, lock or a problem stay in the one-by-one queue` : ""}. Check {sample.length} picked at random. If every one is right, approve the other {rest.length} in one go. If any is wrong, the batch goes back to one-by-one review.
      </span>
      <div className="sample-grid" aria-label="Sample">
        {sample.map((d, i) => (
          <span key={d.id} className={`sample-dot ${state[d.id] ?? "todo"}${i === idx && !done && !failed ? " now" : ""}`}>
            <strong>{(loanNames[d.loanId] ?? "Loan").split(" ")[0]}</strong>
            <span>{state[d.id] === "ok" ? "Right" : state[d.id] === "wrong" ? "Wrong" : i === idx ? "Checking" : "Next"}</span>
          </span>
        ))}
      </div>

      {failed ? (
        <div className="banner warn">A sample was wrong or needed an edit, so this batch goes back to one-by-one review. <Link href="/inbox?tab=send">Open the one-by-one queue</Link>. The reason is saved against this message type&apos;s score.</div>
      ) : done ? (
        <div className="stack" style={{ gap: 8 }}>
          <span>All {sample.length} samples were right.</span>
          <div className="btn-row" style={{ alignItems: "center" }}>
            <button type="button" className="btn primary" disabled={pending} onClick={sendRest}>{progress ?? `Approve${sendEnabled ? " and send" : ""} the other ${rest.length}`}</button>
          </div>
        </div>
      ) : cur ? (
        <div className="stack" style={{ gap: 8 }}
          onKeyDown={(e) => {
            if (pending || editing || wrong || (e.target as HTMLElement).tagName === "TEXTAREA" || (e.target as HTMLElement).tagName === "INPUT") return;
            if (e.key === "a") decide(true);
            if (e.key === "e") setEditing(true);
            if (e.key === "x") setWrong(true);
          }}
          tabIndex={-1}
        >
          <span className="small mono muted">To: {loanNames[cur.loanId] ?? "Loan"} · {cur.to ?? "no address"} · {cur.subject}</span>
          {editing ? (
            <textarea className="input" style={{ minHeight: 220, fontFamily: "inherit" }} value={text} onChange={(e) => setText(e.target.value)} aria-label="Message text" />
          ) : (
            <div className="email-preview">{text}</div>
          )}
          {wrong ? (
            <div className="btn-row" style={{ alignItems: "center" }}>
              <label className="small" htmlFor="wrong-cat">What&apos;s wrong</label>
              <select id="wrong-cat" className="input" style={{ maxWidth: 220 }} value={category} onChange={(e) => setCategory(e.target.value)}>
                {REJECT_CATEGORIES.map((c) => <option key={c}>{c}</option>)}
              </select>
              <input className="input" style={{ maxWidth: 320 }} placeholder="Details (optional)" value={reason} onChange={(e) => setReason(e.target.value)} />
              <button type="button" className="btn" disabled={pending} onClick={() => decide(false)}>Reject sample</button>
              <button type="button" className="btn link" onClick={() => setWrong(false)}>Cancel</button>
            </div>
          ) : (
            <div className="btn-row" style={{ alignItems: "center" }}>
              <button type="button" className="btn primary" disabled={pending} onClick={() => decide(true)}>{text.trim() !== cur.body.trim() ? "Right after my edit" : "Looks right"}{sendEnabled ? " (sends it)" : ""}</button>
              <button type="button" className="btn" onClick={() => setEditing((x) => !x)}>{editing ? "Done editing" : "Edit"}</button>
              <button type="button" className="btn" onClick={() => setWrong(true)}>Something&apos;s wrong</button>
              <span className="small muted"><kbd>A</kbd> right · <kbd>E</kbd> edit · <kbd>X</kbd> wrong</span>
            </div>
          )}
        </div>
      ) : null}
      {msg ? <span className="small">{msg}</span> : null}
    </section>
  );
}
