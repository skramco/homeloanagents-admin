"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { refreshPipelineAction } from "@/app/(app)/pipeline-actions";

/** "From the 2:15 PM sync · Refresh now": pages read the saved copy; this runs the sync on demand. */
export function RefreshPipeline({ syncedAt }: { syncedAt: string | null }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const when = syncedAt
    ? new Date(syncedAt).toLocaleTimeString("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", minute: "2-digit" })
    : null;
  return (
    <span className="small">
      {when ? <>From the {when} PT sync. </> : <>Read live from Vesta. </>}
      <button
        type="button"
        className="btn link"
        style={{ minHeight: 0, padding: 0 }}
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await refreshPipelineAction();
            setMsg(r.ok ? r.note : r.error);
            if (r.ok) router.refresh();
          })
        }
      >
        {pending ? "Refreshing…" : "Refresh now"}
      </button>
      {msg ? <> {msg}</> : null}
    </span>
  );
}
