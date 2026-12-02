"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { setLadderAction } from "@/app/(app)/task-actions";
import { LEVEL_LABEL, type Level } from "@/lib/ladder-labels";

export type LadderRow = {
  key: string;
  kind: "message" | "plan";
  label: string;
  level: Level;
  levelBy: string | null;
  levelAt: string | null;
  levelWhy: string | null;
  reviewed: number;
  ratePct: number | null;
  recent: boolean[];
  reasons: string[];
  qualifies: boolean;
  why: string;
};

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "");

/** One row per message type and bot plan kind: its rung, its score, and the button to move it. */
export function LadderTable({ rows, me }: { rows: LadderRow[]; me: string }) {
  if (!rows.length) return <span className="muted small">No reviews in the last 30 days yet. Scores appear here as people approve, edit and reject the bots&apos; work.</span>;
  return (
    <div className="stack" style={{ gap: 0 }}>
      <div className="trow ladder head small muted" role="row">
        <span>What</span>
        <span>Rung</span>
        <span>Last 30 days</span>
        <span>Last 10</span>
        <span>Why people changed it</span>
        <span />
      </div>
      {rows.map((r) => <Row key={r.key} r={r} me={me} />)}
    </div>
  );
}

function Row({ r, me }: { r: LadderRow; me: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const move = (to: Level) =>
    start(async () => {
      const res = await setLadderAction(r.key, to);
      setMsg(res.ok ? res.note ?? null : res.error);
      router.refresh();
    });
  return (
    <div className="trow ladder small" role="row">
      <span>
        <strong>{r.label}</strong>
        <span className="muted"> · {r.kind === "message" ? "Message" : "Vesta plan"}</span>
      </span>
      <span title={r.levelWhy ?? undefined}>
        <span className={r.level === "batch" ? "pill ok" : "pill muted"}>{LEVEL_LABEL[r.level]}</span>
        {r.levelBy ? <span className="muted"> {r.levelBy}, {when(r.levelAt)}</span> : null}
      </span>
      <span>{r.reviewed} reviewed{r.ratePct !== null ? <> · <strong>{r.ratePct}%</strong> right as written</> : null}</span>
      <span className="ladder-dots" aria-label={`Last ${Math.min(10, r.recent.length)}: ${r.recent.slice(0, 10).filter(Boolean).length} right`}>
        {r.recent.slice(0, 10).map((ok, i) => <span key={i} className={ok ? "dot ok" : "dot bad"} />)}
      </span>
      <span className="muted">{r.reasons.length ? r.reasons.join(" · ") : "—"}</span>
      <span className="btn-row" style={{ justifyContent: "flex-end", alignItems: "center" }}>
        {r.level === "single" ? (
          <button type="button" className="btn" disabled={pending || !r.qualifies || me !== "Mark"} title={me !== "Mark" ? "Only Mark moves a bot up" : r.why} onClick={() => move("batch")}>
            {r.qualifies ? "Move to batch review" : r.why}
          </button>
        ) : (
          <button type="button" className="btn link" disabled={pending || (me !== "Mark" && me !== "Lorinn")} onClick={() => move("single")}>Back to one by one</button>
        )}
        {msg ? <span className="small">{msg}</span> : null}
      </span>
    </div>
  );
}
