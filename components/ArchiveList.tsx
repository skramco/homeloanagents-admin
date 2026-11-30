"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { changeArchive, type ArchiveItem } from "@/app/(app)/archive-actions";
import type { ArchiveAction, ArchiveKind } from "@/lib/archive";
import { useWorkspace } from "./Workspace";

export type ListItem = ArchiveItem & {
  title: string;
  sub?: string;
  at?: string;
  href?: string;
  archivedBy?: string;
  archivedAt?: string;
};

const NOUN: Record<ArchiveKind, [string, string]> = { lead: ["lead", "leads"], question: ["question", "questions"] };
const when = (iso?: string) =>
  iso ? new Date(iso).toLocaleString("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";

export function actionMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/Server Action|failed-to-find|deployment/i.test(msg)) return "The app was just updated. Reload the page and try again.";
  return `Something went wrong: ${msg}`;
}

/** Runs an archive action and reports the outcome in the toast. */
export function useArchive(kind: ArchiveKind) {
  const ws = useWorkspace();
  const router = useRouter();
  const [pending, start] = useTransition();
  const run = (action: ArchiveAction, items: ArchiveItem[], after?: () => void) =>
    start(async () => {
      const [one, many] = NOUN[kind];
      try {
        const r = await changeArchive(kind, action, items.map(({ id, label, snapshot }) => ({ id, label, snapshot })), action === "delete" ? "delete" : undefined);
        if (!r.ok) {
          ws.flash(r.error);
          return;
        }
        const verb = action === "archive" ? "Archived" : action === "restore" ? "Restored" : "Deleted";
        ws.flash(`${verb} ${r.changed} ${r.changed === 1 ? one : many}.${r.skipped ? ` ${r.skipped} already were.` : ""}${action === "archive" ? " Find them under Archived." : ""}`);
        after?.();
        router.refresh();
      } catch (err) {
        ws.flash(actionMessage(err));
      }
    });
  return { pending, run };
}

/** The confirm step before a delete. Deleting hides for good; the record itself is kept. */
export function DeleteConfirm({ count, kind, pending, onConfirm, onCancel }: { count: number; kind: ArchiveKind; pending: boolean; onConfirm: () => void; onCancel: () => void }) {
  const [one, many] = NOUN[kind];
  return (
    <div className="card alert" role="alertdialog" aria-label={`Delete ${count} ${count === 1 ? one : many}`}>
      <strong>Delete {count} {count === 1 ? one : many} for good?</strong>
      <span className="small">
        {kind === "lead"
          ? "They disappear from every view here and can't be restored from the admin. The lead record and call are kept in the database for record retention."
          : "They disappear from the inbox and can't be restored from the admin. The email or text stays in the support mailbox for record retention."}{" "}
        If you might want them later, archive instead.
      </span>
      <div className="btn-row">
        <button type="button" className="btn" style={{ borderColor: "#A3261B", color: "#A3261B" }} disabled={pending} onClick={onConfirm}>
          {pending ? "Deleting…" : `Yes, delete ${count === 1 ? `this ${one}` : `${count} ${many}`}`}
        </button>
        <button type="button" className="btn" disabled={pending} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

/** The bar above a selectable list: select all, and the actions for what's selected. */
export function BulkBar({
  kind,
  mode,
  total,
  selected,
  onSelectAll,
  onClear,
  onAction,
  pending,
}: {
  kind: ArchiveKind;
  mode: "active" | "archived";
  total: number;
  selected: number;
  onSelectAll: () => void;
  onClear: () => void;
  onAction: (a: ArchiveAction) => void;
  pending: boolean;
}) {
  const [, many] = NOUN[kind];
  const all = total > 0 && selected === total;
  return (
    <div className="btn-row" style={{ alignItems: "center" }}>
      <label className="small" style={{ display: "inline-flex", gap: 6, alignItems: "center", cursor: "pointer" }}>
        <input type="checkbox" checked={all} ref={(el) => { if (el) el.indeterminate = selected > 0 && !all; }} onChange={() => (all ? onClear() : onSelectAll())} disabled={!total} />
        {selected ? `${selected} selected` : `Select all ${total} ${many}`}
      </label>
      {mode === "active" ? (
        <button type="button" className="btn primary" disabled={!selected || pending} onClick={() => onAction("archive")}>Archive{selected ? ` ${selected}` : ""}</button>
      ) : (
        <button type="button" className="btn primary" disabled={!selected || pending} onClick={() => onAction("restore")}>Restore{selected ? ` ${selected}` : ""}</button>
      )}
      <button type="button" className="btn" disabled={!selected || pending} onClick={() => onAction("delete")}>Delete{selected ? ` ${selected}` : ""}…</button>
      {selected ? <button type="button" className="btn link" onClick={onClear}>Clear</button> : null}
    </div>
  );
}

/** A list of leads or questions with checkboxes, bulk archive/restore, and a confirmed delete. */
export function ArchiveList({ kind, mode, items, empty }: { kind: ArchiveKind; mode: "active" | "archived"; items: ListItem[]; empty: string }) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState<string[] | null>(null);
  const { pending, run } = useArchive(kind);
  const sel = items.filter((i) => picked.has(i.id));
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const act = (action: ArchiveAction, list: ListItem[]) => {
    if (!list.length) return;
    if (action === "delete") return setConfirming(list.map((i) => i.id));
    run(action, list, () => setPicked(new Set()));
  };
  const toDelete = confirming ? items.filter((i) => confirming.includes(i.id)) : [];
  return (
    <div className="stack" style={{ gap: 10 }}>
      <BulkBar kind={kind} mode={mode} total={items.length} selected={sel.length} pending={pending} onSelectAll={() => setPicked(new Set(items.map((i) => i.id)))} onClear={() => setPicked(new Set())} onAction={(a) => act(a, sel)} />
      {confirming ? (
        <DeleteConfirm count={toDelete.length} kind={kind} pending={pending} onCancel={() => setConfirming(null)} onConfirm={() => run("delete", toDelete, () => { setConfirming(null); setPicked(new Set()); })} />
      ) : null}
      <div className="card" style={{ padding: 0, gap: 0 }}>
        {items.length === 0 ? <span className="muted" style={{ padding: 16 }}>{empty}</span> : null}
        {items.map((i) => (
          <div key={i.id} className="archive-row" style={{ display: "flex", gap: 12, alignItems: "flex-start", padding: "12px 16px", borderBottom: "1px solid #EFEBE2", background: picked.has(i.id) ? "var(--emerald-50)" : undefined }}>
            <input type="checkbox" aria-label={`Select ${i.title}`} checked={picked.has(i.id)} onChange={() => toggle(i.id)} style={{ marginTop: 4 }} />
            <span className="cell-col" style={{ flex: 1, minWidth: 0 }}>
              <span style={{ fontWeight: 600, fontSize: 14 }}>{i.href ? <Link href={i.href}>{i.title}</Link> : i.title}</span>
              {i.sub ? <span className="small muted" style={{ overflowWrap: "anywhere" }}>{i.sub}</span> : null}
              <span className="small muted">
                {i.at ? when(i.at) : ""}
                {i.archivedBy ? ` · archived by ${i.archivedBy}${i.archivedAt ? ` ${when(i.archivedAt)}` : ""}` : ""}
              </span>
            </span>
            <span className="btn-row" style={{ flexShrink: 0 }}>
              <button type="button" className="btn" style={{ minHeight: 32, padding: "4px 10px" }} disabled={pending} onClick={() => act(mode === "active" ? "archive" : "restore", [i])}>
                {mode === "active" ? "Archive" : "Restore"}
              </button>
              <button type="button" className="btn" style={{ minHeight: 32, padding: "4px 10px" }} disabled={pending} onClick={() => act("delete", [i])}>Delete…</button>
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
