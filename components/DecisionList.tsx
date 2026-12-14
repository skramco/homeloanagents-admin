"use client";

import { useState } from "react";
import type { DecisionItem } from "@/lib/decisions";
import type { Draft } from "@/lib/drafts";
import { NowRow } from "./DecisionRow";
import { BulkBar, DeleteConfirm, useArchive } from "./ArchiveList";
import { questionItem } from "./DraftQueue";
import type { ArchiveAction } from "@/lib/archive";

/**
 * The Decisions list. Borrower questions can be picked, archived or deleted right here
 * (one at a time or in bulk), which also takes them out of Inbox > Questions.
 */
export function DecisionList({ items, questions, archivable }: { items: DecisionItem[]; questions: Draft[]; archivable: boolean }) {
  const byId = new Map(questions.map((d) => [`draft:${d.id}`, d]));
  const pickable = archivable ? items.filter((i) => i.kind === "question" && byId.has(i.id)) : [];
  const archive = useArchive("question");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState<string[] | null>(null);
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const drafts = (ids: string[]) => ids.map((id) => byId.get(id)).filter((d): d is Draft => Boolean(d));
  const act = (action: ArchiveAction, ids: string[]) => {
    if (!ids.length) return;
    if (action === "delete") return setConfirming(ids);
    archive.run(action, drafts(ids).map(questionItem), () => setPicked(new Set()));
  };
  const selected = pickable.filter((i) => picked.has(i.id)).map((i) => i.id);
  return (
    <>
      {pickable.length ? (
        <BulkBar
          kind="question"
          mode="active"
          total={pickable.length}
          selected={selected.length}
          pending={archive.pending}
          onSelectAll={() => setPicked(new Set(pickable.map((i) => i.id)))}
          onClear={() => setPicked(new Set())}
          onAction={(a) => act(a, selected)}
        />
      ) : null}
      {confirming ? (
        <DeleteConfirm
          count={confirming.length}
          kind="question"
          pending={archive.pending}
          onCancel={() => setConfirming(null)}
          onConfirm={() => archive.run("delete", drafts(confirming).map(questionItem), () => { setConfirming(null); setPicked(new Set()); })}
        />
      ) : null}
      {items.map((i) => {
        const can = archivable && i.kind === "question" && byId.has(i.id);
        return (
          <NowRow
            key={i.id}
            i={i}
            pick={can ? <input type="checkbox" aria-label={`Select ${i.title}`} checked={picked.has(i.id)} onChange={() => toggle(i.id)} style={{ marginTop: 3 }} /> : undefined}
            extra={can ? <button type="button" className="btn" disabled={archive.pending} onClick={() => act("delete", [i.id])}>Delete…</button> : undefined}
          />
        );
      })}
    </>
  );
}
