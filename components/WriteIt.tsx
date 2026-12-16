"use client";

import { useState, useTransition } from "react";
import { draftNoteAction } from "@/app/(app)/do-actions";

type Msg = { ok: boolean; text: string } | null;
const Note = ({ m }: { m: Msg }) => (m ? <span className="small" style={{ color: m.ok ? "var(--emerald-800)" : "#A3261B" }}>{m.text}</span> : null);

/**
 * "Write it": a bot drafts the Vesta note from the loan and the task (or condition), using what
 * the person already typed. Only on a click; the draft lands in the box to edit before saving.
 */
export function WriteIt({ loanRef, about, text, onText }: { loanRef: string; about: Parameters<typeof draftNoteAction>[1]; text: string; onText: (t: string) => void }) {
  const [pending, start] = useTransition();
  const [note, setNote] = useState<Msg>(null);
  return (
    <span className="cell-col" style={{ gap: 2 }}>
      <button
        type="button"
        className="btn"
        disabled={pending}
        title="A bot drafts the note from the loan and this task. Fill in anything in [brackets], then save."
        onClick={() =>
          start(async () => {
            const r = await draftNoteAction(loanRef, about, text);
            if (!r.ok) return setNote({ ok: false, text: r.error });
            onText(r.text);
            setNote(r.by === "grok" ? { ok: true, text: "Drafted. Fill in any [brackets]." } : { ok: true, text: `Plain draft (${r.why ?? "no bot"}). Fill in any [brackets].` });
          })
        }
      >
        {pending ? "Writing…" : "✨ Write it"}
      </button>
      {note ? <Note m={note} /> : null}
    </span>
  );
}
