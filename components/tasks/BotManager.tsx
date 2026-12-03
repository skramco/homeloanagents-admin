"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { saveBotAction } from "@/app/(app)/task-actions";
import type { BotSettings } from "@/lib/tasks/store";

export type BotCard = {
  id: string;
  name: string;
  owns: string;
  supervisor: string;
  taskCount: number;
  open: number;
  ready: number;
  late: number;
  needsHuman: number;
  /** Borrower or agent follow-ups due now that this bot drafts into the Inbox when it's on. */
  followUps: number;
  settings: Pick<BotSettings, "enabled" | "autonomy" | "sender_email" | "notes" | "vesta_user_id" | "vesta_user_name" | "vesta_prod_user_id" | "vesta_prod_user_name"> & { updated_by: string | null; updated_at: string | null };
};

const AUTONOMY: { id: BotSettings["autonomy"]; label: string; note: string }[] = [
  { id: "draft", label: "Draft only", note: "Drafts messages and says what to do in Vesta; a person does the Vesta work." },
  { id: "act_with_review", label: "Act after a person OKs its plan", note: "Writes a plan of exactly what it will change in Vesta. After a person clicks OK (Inbox, Bot plans), it does it as its Vesta user." },
  { id: "act", label: "Act after OK (same as above)", note: "Works like the level above: every Vesta change needs a person's OK (Mark, Dec 2). Plans of one kind can be OK'd together once that kind reaches batch review on the Console ladder." },
];

export function BotManager({ bots, canEdit, saved }: { bots: BotCard[]; canEdit: boolean; saved: boolean }) {
  return (
    <div className="grid-auto" style={{ ["--min" as string]: "330px" }}>
      {bots.map((b) => <Card key={b.id} b={b} canEdit={canEdit && saved} />)}
    </div>
  );
}

function Card({ b, canEdit }: { b: BotCard; canEdit: boolean }) {
  const router = useRouter();
  const [s, setS] = useState(b.settings);
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const dirty = JSON.stringify(s) !== JSON.stringify(b.settings);
  const save = () => start(async () => {
    const r = await saveBotAction(b.id, { enabled: s.enabled, autonomy: s.autonomy, sender_email: s.sender_email, notes: s.notes, vesta_user_id: s.vesta_user_id, vesta_user_name: s.vesta_user_name, ...(s.vesta_prod_user_id !== b.settings.vesta_prod_user_id || s.vesta_prod_user_name !== b.settings.vesta_prod_user_name ? { vesta_prod_user_id: s.vesta_prod_user_id, vesta_prod_user_name: s.vesta_prod_user_name } : {}) });
    setMsg(r.ok ? "Saved." : r.error);
    if (r.ok) router.refresh();
  });
  return (
    <div className="card" style={{ gap: 8 }}>
      <div className="btn-row" style={{ justifyContent: "space-between", alignItems: "center" }}>
        <span style={{ fontWeight: 700, fontSize: 15 }}>{b.name} <span className="ai-tag" style={{ marginLeft: 6 }}>GROK</span></span>
        <span className={s.enabled ? "pill ok" : "pill muted"}>{s.enabled ? AUTONOMY.find((a) => a.id === s.autonomy)?.label ?? "On" : "Off"}</span>
      </div>
      <span style={{ fontSize: 13, color: "var(--ink-700)" }}>{b.owns}</span>
      <span className="small">Supervised by <strong>{b.supervisor}</strong></span>
      <span className="small" style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        <span><strong>{b.taskCount}</strong> task types</span>
        <span><strong>{b.open}</strong> open</span>
        <span><strong>{b.ready}</strong> ready now</span>
        {b.late ? <span style={{ color: "#A3261B" }}><strong>{b.late}</strong> late</span> : null}
        {b.needsHuman ? <span style={{ color: "#7A4A00" }}><strong>{b.needsHuman}</strong> need a person</span> : null}
      </span>
      {b.followUps ? (
        <span className="small">
          <strong>{b.followUps}</strong> follow-up{b.followUps === 1 ? "" : "s"} due.{" "}
          {b.settings.enabled && b.settings.autonomy !== "off" ? <Link href="/inbox?tab=send">Drafted in the Inbox</Link> : <span className="muted">Switch it on to draft them in the Inbox.</span>}
        </span>
      ) : null}
      <div className="stack" style={{ gap: 6 }}>
        <label className="btn-row small" style={{ alignItems: "center" }}>
          <input type="checkbox" checked={s.enabled} disabled={!canEdit} onChange={(e) => setS({ ...s, enabled: e.target.checked })} /> Switched on
        </label>
        <select className="input" disabled={!canEdit} value={s.autonomy} onChange={(e) => setS({ ...s, autonomy: e.target.value as BotSettings["autonomy"] })} aria-label="Autonomy">
          {AUTONOMY.filter((a) => !(b.id === "lock_and_pricing" && a.id === "act")).map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
        </select>
        <span className="small muted">{AUTONOMY.find((a) => a.id === s.autonomy)?.note}</span>
        <span className="small muted">Vesta user it acts as through the API (sent as x-userId). Vesta shows this user; our log shows the bot. BETA and PROD have different user IDs.</span>
        <div className="btn-row" style={{ alignItems: "center" }}>
          <span className="pill muted" style={{ minWidth: 48 }}>BETA</span>
          <input className="input mono" style={{ flex: 2 }} disabled={!canEdit} placeholder="Vesta user ID (GUID)" value={s.vesta_user_id ?? ""} onChange={(e) => setS({ ...s, vesta_user_id: e.target.value })} />
          <input className="input" style={{ flex: 1 }} disabled={!canEdit} placeholder="Name in Vesta" value={s.vesta_user_name ?? ""} onChange={(e) => setS({ ...s, vesta_user_name: e.target.value })} />
        </div>
        <div className="btn-row" style={{ alignItems: "center" }}>
          <span className="pill attention" style={{ minWidth: 48 }}>PROD</span>
          <input className="input mono" style={{ flex: 2 }} disabled={!canEdit} placeholder="Vesta user ID (GUID), set by Mark" value={s.vesta_prod_user_id ?? ""} onChange={(e) => setS({ ...s, vesta_prod_user_id: e.target.value })} />
          <input className="input" style={{ flex: 1 }} disabled={!canEdit} placeholder="Name in Vesta" value={s.vesta_prod_user_name ?? ""} onChange={(e) => setS({ ...s, vesta_prod_user_name: e.target.value })} />
        </div>
        <input className="input" disabled={!canEdit} placeholder="Sender address for vendors (optional), e.g. title@homeloanagents.com" value={s.sender_email ?? ""} onChange={(e) => setS({ ...s, sender_email: e.target.value })} />
        {canEdit ? (
          <div className="btn-row" style={{ alignItems: "center" }}>
            <button type="button" className="btn primary" disabled={!dirty || pending} onClick={save}>Save</button>
            {msg ? <span className="small">{msg}</span> : null}
          </div>
        ) : null}
        {b.settings.updated_by ? <span className="small muted">Last changed by {b.settings.updated_by}</span> : null}
      </div>
      <Link href={`/tasks?tab=bots&bot=${b.id}`} className="small">See its queue</Link>
    </div>
  );
}
