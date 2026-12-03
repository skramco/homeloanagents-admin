"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { saveViewSettingsAction, testViewAction, type ViewTest } from "@/app/(app)/settings-actions";
import type { VestaEnv } from "@/lib/vesta/config";
import type { Source, ViewSettingsStatus } from "@/lib/vesta/view-settings";

const SOURCE: Record<Source, string> = {
  settings: "Saved here",
  netlify: "Netlify variable",
  default: "Built-in default",
  none: "Not set",
};

type Row = { pipelineViewId: string; sortColumnId: string };

function EnvViews({
  env,
  s,
  value,
  onChange,
  canEdit,
}: {
  env: VestaEnv;
  s: ViewSettingsStatus["beta"];
  value: Row;
  onChange: (r: Row) => void;
  canEdit: boolean;
}) {
  const [test, setTest] = useState<ViewTest | null>(null);
  const [testing, startTest] = useTransition();
  const label = env.toUpperCase();
  const viewToTest = value.pipelineViewId.trim() || s.inUse.pipelineViewId || "";
  const sortToTest = value.pipelineViewId.trim() ? value.sortColumnId : (s.inUse.sortColumnId ?? "");
  return (
    <section className="card" style={{ gap: 10 }}>
      <div className="btn-row" style={{ justifyContent: "space-between", alignItems: "center" }}>
        <h2>{label} pipeline view</h2>
        <span className={s.configured ? "pill ok" : "pill muted"}>{s.configured ? `${label} connected` : `${label} not connected`}</span>
      </div>
      <span className="small">
        In use: <span className="mono">{s.inUse.pipelineViewId ?? "none"}</span> <span className="pill info">{SOURCE[s.source]}</span>
        {s.inUse.sortColumnId ? <> · sorted by <span className="mono">{s.inUse.sortColumnId}</span></> : null}
      </span>
      <span className="small muted">
        Without a saved view: <span className="mono">{s.fallbackViewId ?? "none"}</span> ({SOURCE[s.fallbackSource]})
      </span>
      <div className="grid-auto" style={{ ["--min" as string]: "280px" }}>
        <label className="stack" style={{ gap: 4 }}>
          <span className="small"><strong>View ID</strong> <span className="muted">· leave empty to use the fallback</span></span>
          <input className="input mono" disabled={!canEdit} value={value.pipelineViewId} placeholder="00000000-0000-0000-0000-000000000000" onChange={(e) => { onChange({ ...value, pipelineViewId: e.target.value }); setTest(null); }} />
        </label>
        <label className="stack" style={{ gap: 4 }}>
          <span className="small"><strong>Sort column ID</strong> <span className="muted">· optional, from the same view</span></span>
          <input className="input mono" disabled={!canEdit} value={value.sortColumnId} placeholder="Optional" onChange={(e) => { onChange({ ...value, sortColumnId: e.target.value }); setTest(null); }} />
        </label>
      </div>
      {canEdit ? (
        <div className="btn-row" style={{ alignItems: "center" }}>
          <button type="button" className="btn" disabled={testing || !viewToTest || !s.configured} onClick={() => startTest(async () => setTest(await testViewAction(env, viewToTest, sortToTest)))}>
            {testing ? "Checking…" : value.pipelineViewId.trim() ? "Test this view" : "Test the view in use"}
          </button>
          <span className="small muted">One Vesta call. Reads only.</span>
        </div>
      ) : null}
      {test ? (
        test.ok ? (
          <div className="banner">
            <strong>{test.total} loan{test.total === 1 ? "" : "s"}</strong> in this view, {test.columns} columns.
            {test.sample.length ? <> First few: {test.sample.map((l) => `${l.name} (${l.stage})`).join(" · ")}.</> : null}
            {test.missing.length ? <> Missing columns the admin uses: {test.missing.join(", ")}. Those fields will show as not set.</> : null}
          </div>
        ) : (
          <div className="banner warn">{test.error}</div>
        )
      ) : null}
    </section>
  );
}

/** Pipeline view per Vesta environment, and the environment the background jobs use. Mark only. */
export function ViewSettingsForm({ status, canEdit }: { status: ViewSettingsStatus; canEdit: boolean }) {
  const router = useRouter();
  const initial = {
    beta: status.beta.saved,
    prod: status.prod.saved,
    backgroundEnv: (status.background.saved ?? "") as "" | VestaEnv,
  };
  const [v, setV] = useState(initial);
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const dirty = JSON.stringify(v) !== JSON.stringify(initial);
  const bg = v.backgroundEnv || status.background.fallback;

  return (
    <div className="stack" style={{ gap: 16 }}>
      <EnvViews env="beta" s={status.beta} value={v.beta} onChange={(beta) => setV({ ...v, beta })} canEdit={canEdit} />
      <EnvViews env="prod" s={status.prod} value={v.prod} onChange={(prod) => setV({ ...v, prod })} canEdit={canEdit} />

      <section className="card" style={{ gap: 10 }}>
        <h2>Background jobs</h2>
        <span className="small muted">
          The loan list sync (every 15 min), draft builder (every 10 min), task sweep (hourly) and morning digest read the view of this
          environment. People pick their own environment with the BETA/PROD switch at the top. Webhooks keep following VESTA_WEBHOOK_ENV.
        </span>
        <label className="stack" style={{ gap: 4, maxWidth: 360 }}>
          <span className="small"><strong>Environment</strong> <span className="muted">· now {status.background.inUse.toUpperCase()}</span></span>
          <select className="input" disabled={!canEdit} value={v.backgroundEnv} onChange={(e) => setV({ ...v, backgroundEnv: e.target.value as "" | VestaEnv })}>
            <option value="">Netlify variable ({status.background.fallback.toUpperCase()})</option>
            <option value="beta">BETA</option>
            <option value="prod">PROD</option>
          </select>
        </label>
        {bg === "prod" ? (
          <div className="banner warn">
            Background jobs will read real PROD loans. They still only read and draft: every message waits in Decisions and every bot plan waits for
            your OK. While testing, keep SENDING_ENABLED off or set SEND_ONLY_TO to your own address.
          </div>
        ) : null}
      </section>

      {canEdit ? (
        <div className="btn-row" style={{ alignItems: "center" }}>
          <button
            type="button"
            className="btn primary"
            disabled={!dirty || pending}
            onClick={() =>
              start(async () => {
                const r = await saveViewSettingsAction(v);
                setMsg(r.ok ? "Saved. Pages and jobs pick it up within a minute." : r.error);
                if (r.ok) router.refresh();
              })
            }
          >
            Save settings
          </button>
          {msg ? <span className="small">{msg}</span> : null}
          {status.updatedBy && status.updatedAt ? (
            <span className="small muted">Last saved by {status.updatedBy}, {new Date(status.updatedAt).toLocaleString("en-US", { timeZone: "America/Los_Angeles", dateStyle: "medium", timeStyle: "short" })} PT</span>
          ) : null}
        </div>
      ) : (
        <span className="small muted">Only Mark can change these.</span>
      )}
    </div>
  );
}
