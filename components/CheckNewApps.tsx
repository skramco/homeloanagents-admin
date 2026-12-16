"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { checkNewAppsAction } from "@/app/(app)/pipeline-actions";

/** Runs the new-application check now instead of waiting up to 5 minutes, and redrafts the latest loans. */
export function CheckNewApps() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <span className="small" style={{ display: "inline-flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
      <button
        type="button"
        className="btn"
        disabled={pending}
        onClick={() =>
          start(async () => {
            setMsg(null);
            const r = await checkNewAppsAction();
            setMsg(r.ok ? r.note : r.error);
            if (r.ok) router.refresh();
          })
        }
      >
        {pending ? "Checking…" : "Check for new applications now"}
      </button>
      {msg ? <span>{msg}</span> : null}
    </span>
  );
}
