"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { resendMessage } from "@/app/(app)/review-actions";

/** Sends a message already approved again, to the same address or another one (for testing). */
export function ResendButton({ id, to, channel }: { id: string; to: string | null; channel: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [addr, setAddr] = useState(to ?? "");
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  if (!open) return <button type="button" className="btn link small" onClick={() => setOpen(true)}>Resend</button>;
  return (
    <span className="btn-row" style={{ alignItems: "center", gap: 6 }}>
      <input className="input" style={{ flex: "0 1 260px" }} value={addr} onChange={(e) => setAddr(e.target.value)} aria-label={channel === "Text" ? "Phone number" : "Email address"} placeholder={channel === "Text" ? "Phone number" : "Email address"} />
      <button
        type="button"
        className="btn"
        disabled={pending || !addr.trim()}
        onClick={() =>
          start(async () => {
            const r = await resendMessage(id, addr);
            setMsg(r.ok ? { ok: true, text: r.note ?? "Sent." } : { ok: false, text: r.error });
            if (r.ok) router.refresh();
          })
        }
      >
        {pending ? "Sending…" : "Send again"}
      </button>
      <button type="button" className="btn link small" onClick={() => setOpen(false)}>Cancel</button>
      {msg ? <span className="small" style={{ color: msg.ok ? "var(--emerald-800)" : "#A3261B" }}>{msg.text}</span> : null}
    </span>
  );
}
