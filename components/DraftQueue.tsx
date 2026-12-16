"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { retrySend, submitReview, writeWithGrokNow } from "@/app/(app)/review-actions";
import type { SavedReviews } from "@/lib/reviews";
import type { Draft, DraftResult, TaskType } from "@/lib/drafts";
import { useWorkspace, type ReviewOutcome, type ReviewTally } from "./Workspace";
import { BulkBar, DeleteConfirm, useArchive } from "./ArchiveList";
import type { ArchiveAction } from "@/lib/archive";
import type { ArchiveItem } from "@/app/(app)/archive-actions";

/** What's kept about an inbox question when it's archived, so the Archived list can show it later. */
export function questionItem(d: Draft): ArchiveItem {
  const i = d.inbound;
  const label = i ? `${i.from}: ${i.subject || i.text.slice(0, 80)}` : d.to ?? d.id;
  return {
    id: d.id,
    label: label.slice(0, 300),
    snapshot: i ? { channel: i.channel, from: i.from, at: i.at, subject: i.subject ?? null, text: i.text.slice(0, 4000), match: i.match, loanId: d.loanId || null } : null,
  };
}

type Pick = { picked: boolean; onPick: () => void; onArchive: () => void; onDelete: () => void; busy: boolean };

/** What the server says about sending, for the banner and the footer preview. */
export type SendInfo = { enabled: boolean; footer: string | null; smsFooter: string; testOnly: boolean; grok: boolean };

// Path to automatic: 95% approved without edits over the last 50 drafts of a type.
const WINDOW = 50;
const TARGET = 0.95;

function Readiness({ type, t }: { type: string; t?: ReviewTally }) {
  const recent = t?.recent ?? [];
  const clean = recent.filter((o) => o === "approved").length;
  const rate = recent.length ? clean / recent.length : 0;
  const ready = recent.length >= WINDOW && rate >= TARGET;
  return (
    <div className="kpi" style={{ cursor: "default" }}>
      <span className="kpi-label">{type}</span>
      <span className="kpi-value" style={{ fontSize: 22 }}>{recent.length ? `${Math.round(rate * 100)}%` : "—"}</span>
      <span className="small muted">
        approved as written · {recent.length}/{WINDOW} reviewed
      </span>
      <span className="small muted">
        {t ? `${t.approved} approved · ${t.edited} edited · ${t.rejected} rejected` : "No reviews yet"}
      </span>
      <span className={ready ? "pill ok" : "pill muted"} style={{ alignSelf: "flex-start", marginTop: 4 }}>
        {ready ? "Ready for Mark to make automatic" : "Human review"}
      </span>
    </div>
  );
}

const canWrite = (d: Draft) => d.monitor !== "blocked" && d.writtenBy !== "grok";

function DraftCard({ d, loanName, send, saved, writing, onWrite, pick }: { d: Draft; loanName: string; send: SendInfo; saved: boolean; writing: boolean; onWrite: () => void; pick?: Pick }) {
  const ws = useWorkspace();
  const [text, setText] = useState(d.body);
  const [editing, setEditing] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const decide = (outcome: ReviewOutcome, message: string) =>
    start(async () => {
      setError(null);
      let r: Awaited<ReturnType<typeof submitReview>>;
      try {
        r = await submitReview(d, outcome, text, reason);
      } catch (err) {
        setError(actionError(err));
        return;
      }
      if (!r.ok) {
        setError(r.error);
        return;
      }
      ws.review(d.id, d.taskType, outcome, r.sent ? `${message} Sent to ${d.to}.` : r.note ? `${message} ${r.note}` : message);
      if (r.saved) router.refresh();
    });
  const mine = d.reviewer === ws.role || (d.monitor === "flagged" && ws.role === "Mark");
  const changed = text.trim() !== d.body.trim();
  const blocked = d.monitor === "blocked";
  const needsMark = d.monitor === "flagged";
  return (
    <div className={mine ? "card mine" : "card"}>
      <div className="btn-row" style={{ justifyContent: "space-between", alignItems: "center" }}>
        <span className="small muted">
          {pick ? <input type="checkbox" aria-label="Select this question" checked={pick.picked} onChange={pick.onPick} style={{ marginRight: 8, verticalAlign: "middle" }} /> : null}
          <span className="pill info" style={{ marginRight: 6 }}>{d.taskType}</span>
          <span className="bot-name">{d.bot}</span>
          {d.writtenBy === "grok" ? <span className="pill info" style={{ marginLeft: 6 }}>Written by Grok</span> : null}
          {d.writtenBy === "template" ? <span className="pill muted" style={{ marginLeft: 6 }} title={d.writtenNote}>{d.writtenNote && d.writtenNote !== "Not written by Grok yet" ? `Template (${d.writtenNote})` : "Template"}</span> : null}{" "}
          · {d.channel} to{" "}
          {d.loanId ? <Link href={`/loans/${d.loanId}`}>{loanName}</Link> : "unmatched sender"} {d.to ? `(${d.to})` : ""} · reviewer: {needsMark ? "Mark" : d.reviewer}
          {mine ? <span className="yours">Yours</span> : null}
        </span>
        <span className={`pill ${d.monitor}`}>Monitor: {d.monitor}</span>
      </div>
      {d.inbound ? (
        <div className="preview" style={{ background: "var(--paper, #FBF9F4)" }}>
          <span className="small muted">
            {d.inbound.channel} from {d.inbound.from} · {new Date(d.inbound.at).toLocaleString("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
            {d.inbound.subject ? ` · ${d.inbound.subject}` : ""}
          </span>
          <span style={{ whiteSpace: "pre-line" }}>{d.inbound.text}</span>
          <span className={d.loanId && !/^Matches/.test(d.inbound.match) ? "pill ok" : "pill warn"} style={{ alignSelf: "flex-start" }}>
            {d.loanId && !/^Matches/.test(d.inbound.match) ? `Matched: ${d.inbound.match}` : d.inbound.match}
          </span>
        </div>
      ) : null}
      <div className="preview">
        {d.subject ? <strong>{d.subject}</strong> : <span className="small muted">Text reply</span>}
        {editing ? (
          <textarea className="input" style={{ minHeight: 220, fontFamily: "inherit", lineHeight: 1.45 }} value={text} onChange={(e) => setText(e.target.value)} aria-label="Edit draft" />
        ) : (
          <span>{text}</span>
        )}
        {d.channel === "Email" ? (
          <details className="footer-note">
            <summary style={{ cursor: "pointer" }}>Sent in the HomeLoanAgents email layout with the standard footer</summary>
            <span style={{ whiteSpace: "pre-line" }}>{send.footer}</span>
          </details>
        ) : <span className="footer-note">{send.smsFooter}</span>}
      </div>
      {d.note ? <span style={{ fontSize: 13, color: "#A3261B" }}>{d.note}</span> : null}
      {error ? <span role="alert" style={{ fontSize: 13, color: "#A3261B" }}>{error}</span> : null}
      {rejecting ? (
        <div className="btn-row" style={{ alignItems: "center" }}>
          <label className="small muted" htmlFor={`why-${d.id}`}>Why reject it? This teaches the bot.</label>
          <input id={`why-${d.id}`} className="input" style={{ flex: "1 1 240px" }} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. wrong condition, too long, tone" />
          <button type="button" className="btn" disabled={pending} onClick={() => decide("rejected", "Rejected. The reason is saved as training data.")}>Reject</button>
          <button type="button" className="btn" onClick={() => setRejecting(false)}>Cancel</button>
        </div>
      ) : (
        <div className="btn-row">
          <button
            type="button"
            className="btn primary"
            disabled={pending || blocked || (needsMark && ws.role !== "Mark")}
            title={needsMark && ws.role !== "Mark" ? "Only Mark can approve pricing language" : undefined}
            onClick={() => decide(changed ? "edited" : "approved", changed ? "Edited and approved. The edit is saved as training data." : "Approved as written.")}
          >
            {pending ? (send.enabled ? "Sending…" : "Saving…") : `${changed ? "Approve with my edits" : "Approve"}${send.enabled && saved ? " and send" : ""}`}
          </button>
          {send.grok && canWrite(d) && !changed ? (
            <button type="button" className="btn" disabled={writing || pending} onClick={onWrite}>
              {writing ? <><span className="spinner" aria-hidden /> Grok is writing…</> : "Write with Grok"}
            </button>
          ) : null}
          <button type="button" className="btn" onClick={() => setEditing((e) => !e)}>{editing ? "Done editing" : "Edit"}</button>
          <button type="button" className="btn" onClick={() => setRejecting(true)}>Reject</button>
          {pick ? (
            <>
              <button type="button" className="btn" disabled={pick.busy || pending} onClick={pick.onArchive} title="Hide it from the inbox. Restore it any time from Archived.">Archive</button>
              <button type="button" className="btn" disabled={pick.busy || pending} onClick={pick.onDelete}>Delete…</button>
            </>
          ) : null}
        </div>
      )}
    </div>
  );
}

/** A server action that throws (most often: the app was updated while this page was open). */
function actionError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/Server Action|failed-to-find|deployment/i.test(msg)) return "The app was just updated. Reload the page and try again. Your review wasn’t saved.";
  return `Something went wrong: ${msg}. Reload the page and check Recently reviewed before trying again.`;
}

/** Reviewed messages, newest first, with what happened when sending and a retry for held or failed ones. */
export function RecentList({ recent }: { recent: SavedReviews["recent"] }) {
  return (
    <div className="stack" style={{ gap: 6, marginTop: 8 }}>
            {recent.map((r) => (
              <span key={r.id} className="small">
                <span className={r.send_status === "sent" ? "pill ok" : r.send_status === "failed" ? "pill attention" : r.outcome === "rejected" ? "pill muted" : "pill warn"} style={{ marginRight: 8 }}>
                  {r.outcome === "rejected" ? "Rejected" : r.send_status === "sent" ? "Sent" : r.send_status === "failed" ? "Failed" : r.send_status === "sending" ? "Sending" : "Not sent"}
                </span>
                {r.task_type} to {r.to_address ?? "no address"} · {r.reviewed_by} ·{" "}
                {new Date(r.sent_at ?? r.reviewed_at).toLocaleString("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
                {r.send_error ? <span style={{ color: "#A3261B" }}> · {r.send_error}</span> : null}
                {r.outcome !== "rejected" && (r.send_status === "held" || r.send_status === "failed") ? <RetryButton id={r.id} /> : null}
              </span>
            ))}
          </div>
  );
}

function RetryButton({ id }: { id: string }) {
  const ws = useWorkspace();
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      className="btn"
      style={{ marginLeft: 8, padding: "2px 10px", minHeight: 0 }}
      disabled={pending}
      onClick={() =>
        start(async () => {
          let r: Awaited<ReturnType<typeof retrySend>>;
          try {
            r = await retrySend(id);
          } catch (err) {
            ws.flash(actionError(err));
            return;
          }
          ws.flash(!r.ok ? r.error : r.sent ? "Sent." : r.note ?? "Not sent.");
          router.refresh();
        })
      }
    >
      {pending ? "Sending…" : "Send now"}
    </button>
  );
}

type QueueProps = {
  result: DraftResult;
  saved: SavedReviews;
  send: SendInfo;
  loanNames: Record<string, string>;
  title?: string;
  intro?: string;
  readiness?: TaskType[];
  /** Shown above the queue, e.g. which inboxes are connected. */
  status?: React.ReactNode;
  /** Tabs under the heading. */
  nav?: React.ReactNode;
  empty?: string;
  /** Lets a person archive or delete inbox questions, one at a time or in bulk. */
  archivable?: boolean;
};

export function DraftQueue({
  result,
  saved,
  send,
  loanNames,
  title = "Outbound review",
  intro = "The bots draft every borrower message from live Vesta data. Nothing goes out until a person approves it. Each approve, edit or reject counts toward that message type going automatic.",
  readiness = ["Daily update", "Condition request"],
  status,
  nav,
  empty = "Nothing waiting for review.",
  archivable = false,
}: QueueProps) {
  const archive = useArchive("question");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState<Draft[] | null>(null);
  const togglePick = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const archiveAct = (action: ArchiveAction, list: Draft[]) => {
    if (!list.length) return;
    if (action === "delete") return setConfirming(list);
    archive.run(action, list.map(questionItem), () => setPicked(new Set()));
  };
  const ws = useWorkspace();
  const [type, setType] = useState<TaskType | "all">("all");
  // Drafts Grok wrote on request during this visit, by id. Page loads only show cached ones.
  const [written, setWritten] = useState<Record<string, Draft>>({});
  const [writing, setWriting] = useState<Record<string, boolean>>({});
  const [progress, setProgress] = useState<string | null>(null);
  const drafts = result.drafts.map((d) => written[d.id] ?? d);
  const write = async (batch: Draft[]): Promise<boolean> => {
    setWriting((w) => ({ ...w, ...Object.fromEntries(batch.map((d) => [d.id, true])) }));
    try {
      const r = await writeWithGrokNow(batch);
      if (!r.ok) {
        ws.flash(r.error);
        return false;
      }
      setWritten((w) => ({ ...w, ...Object.fromEntries(r.drafts.map((d) => [d.id, d])) }));
      return true;
    } catch (err) {
      ws.flash(actionError(err));
      return false;
    } finally {
      setWriting((w) => ({ ...w, ...Object.fromEntries(batch.map((d) => [d.id, false])) }));
    }
  };
  const writeAll = async (list: Draft[]) => {
    const todo = list.filter(canWrite);
    for (let i = 0; i < todo.length; i += 5) {
      setProgress(`Grok is writing ${Math.min(i + 5, todo.length)} of ${todo.length}…`);
      if (!(await write(todo.slice(i, i + 5)))) break;
    }
    setProgress(null);
  };
  const isDone = (id: string) => Boolean(ws.done[id] || saved.reviewed[id]);
  const tallies = saved.available ? saved.tallies : ws.reviews;
  const open = drafts.filter((d) => !isDone(d.id) && (type === "all" || d.taskType === type));
  const types = Array.from(new Set(drafts.map((d) => d.taskType)));
  return (
    <div className="stack">
      <header className="page-head">
        <h1>{title}</h1>
        <span className="muted">{intro}</span>
      </header>
      {nav}
      <div className="banner warn">
        {!saved.available
          ? `Approving doesn’t send anything, and reviews are only kept in this browser. ${saved.problem ?? ""}`
          : send.enabled
            ? `Approving sends the message right away (email through Resend, texts through Twilio)${send.testOnly ? ", but only to the addresses on the SEND_ONLY_TO test list" : ""}. Every review is saved with who made it and the text as sent.`
            : "Sending is off, so approving saves the decision without sending. Every review is saved with who made it and the text as approved."}
      </div>
      {status}
      {result.errors.length ? <div className="banner warn">Some loans couldn’t be drafted: {result.errors.slice(0, 3).join(" · ")}</div> : null}

      <section className="stack" style={{ gap: 8 }}>
        <span className="section-label">Path to automatic · 95% approved as written over the last {WINDOW}</span>
        <div className="grid-auto" style={{ ["--min" as string]: "220px" }}>
          {readiness.map((t) => (
            <Readiness key={t} type={t} t={tallies[t]} />
          ))}
        </div>
      </section>

      <div className="btn-row" style={{ alignItems: "center" }}>
        <button type="button" className="chip" aria-pressed={type === "all"} onClick={() => setType("all")}>All {drafts.filter((d) => !isDone(d.id)).length}</button>
        {types.map((t) => (
          <button key={t} type="button" className="chip" aria-pressed={type === t} onClick={() => setType(t)}>
            {t} {drafts.filter((d) => d.taskType === t && !isDone(d.id)).length}
          </button>
        ))}
        <span className="small muted">
          {!status ? (
            <>
              Drafted from {result.checked} active Vesta loan{result.checked === 1 ? "" : "s"}
              {result.skipped ? ` (${result.skipped} more not drafted yet)` : ""}.
            </>
          ) : (
            <>Matched against {result.checked} active Vesta loan{result.checked === 1 ? "" : "s"} and intake calls.</>
          )}
        </span>
      </div>

      {saved.recent.length ? (
        <details className="card" open={saved.recent.some((r) => r.send_status === "failed" || (r.send_status === "held" && r.send_error))}>
          <summary className="section-label" style={{ cursor: "pointer" }}>Recently reviewed · what was sent</summary>
          <RecentList recent={saved.recent} />
        </details>
      ) : null}

      {send.grok && open.some(canWrite) ? (
        <div className="btn-row" style={{ alignItems: "center" }}>
          <button type="button" className="btn" disabled={Boolean(progress)} onClick={() => void writeAll(open)}>
            {progress ? <><span className="spinner" aria-hidden /> {progress}</> : `Write ${open.filter(canWrite).length === 1 ? "it" : `all ${open.filter(canWrite).length}`} with Grok`}
          </button>
          <span className="small muted">Drafts start from the template. Grok rewrites them only when you ask, and keeps its wording for the day.</span>
        </div>
      ) : null}
      {archivable && open.length ? (
        <BulkBar
          kind="question"
          mode="active"
          total={open.length}
          selected={open.filter((d) => picked.has(d.id)).length}
          pending={archive.pending}
          onSelectAll={() => setPicked(new Set(open.map((d) => d.id)))}
          onClear={() => setPicked(new Set())}
          onAction={(a) => archiveAct(a, open.filter((d) => picked.has(d.id)))}
        />
      ) : null}
      {confirming ? (
        <DeleteConfirm
          count={confirming.length}
          kind="question"
          pending={archive.pending}
          onCancel={() => setConfirming(null)}
          onConfirm={() => archive.run("delete", confirming.map(questionItem), () => { setConfirming(null); setPicked(new Set()); })}
        />
      ) : null}
      {open.length === 0 ? <div className="card ghost"><span className="muted">{empty}</span></div> : null}
      {open.map((d) => (
        <DraftCard
          key={`${d.id}:${d.writtenBy}`}
          d={d}
          loanName={loanNames[d.loanId] ?? "Loan"}
          send={send}
          saved={saved.available}
          writing={Boolean(writing[d.id])}
          onWrite={() => void write([d])}
          pick={archivable ? { picked: picked.has(d.id), onPick: () => togglePick(d.id), onArchive: () => archiveAct("archive", [d]), onDelete: () => archiveAct("delete", [d]), busy: archive.pending } : undefined}
        />
      ))}
    </div>
  );
}

/**
 * One drafted message on the loan page, on the task it belongs to (Mark, 2026-12-16: "I don't know
 * when I'm in the loan that I have an email that was auto-generated and that I need to send").
 * Same card and same buttons as the Inbox; approving here sends it the same way.
 */
export function LoanDraftCard({ d, loanName, send }: { d: Draft; loanName: string; send: SendInfo }) {
  const ws = useWorkspace();
  const [draft, setDraft] = useState(d);
  const [writing, setWriting] = useState(false);
  if (ws.done[d.id]) return <span className="small" style={{ color: "var(--emerald-800)" }}>{ws.done[d.id]}</span>;
  const onWrite = async () => {
    setWriting(true);
    try {
      const r = await writeWithGrokNow([draft]);
      if (r.ok && r.drafts[0]) setDraft(r.drafts[0]);
      else if (!r.ok) ws.flash(r.error);
    } catch (err) {
      ws.flash(actionError(err));
    } finally {
      setWriting(false);
    }
  };
  return <DraftCard key={draft.body} d={draft} loanName={loanName} send={send} saved writing={writing} onWrite={onWrite} />;
}
