import Link from "next/link";
import { cookies } from "next/headers";
import { SeedButton, SettingsForm, TemplateBrowser } from "@/components/tasks/TaskMapAdmin";
import { SESSION_COOKIE, verifySessionValue } from "@/lib/session";
import { authorityLabel, TASK_MAP } from "@/lib/tasks/map";
import { loadSettings, seededVersion, tasksDb } from "@/lib/tasks/store";
import { loadTargets, TARGET_WHY } from "@/lib/tasks/targets";
import { TargetsForm } from "@/components/tasks/TargetsForm";
import { VESTA_STAGES } from "@/lib/tasks/stages";

export default async function TaskMapPage() {
  const [db, settings, seeded, session, targets] = await Promise.all([tasksDb(), loadSettings(), seededVersion(), verifySessionValue((await cookies()).get(SESSION_COOKIE)?.value), loadTargets()]);
  const dev = new Map(TASK_MAP.state_deviations.map((d) => [d.code, d]));
  const today = new Date().toISOString().slice(0, 10);
  return (
    <div className="stack" style={{ gap: 20 }}>
      <div><Link href="/settings" className="btn link" style={{ paddingLeft: 0, textDecoration: "none" }}>Back to settings</Link></div>
      <header className="page-head">
        <h1>Task map</h1>
        <span className="muted">{TASK_MAP.title}. Schema {TASK_MAP.schema_version}, {TASK_MAP.counts.total_tasks} tasks ({TASK_MAP.counts.baseline_tasks} baseline, {TASK_MAP.counts.state_tasks} state). Read-only: change the JSON in the repo to change a task.</span>
      </header>
      <section className="card alert" style={{ gap: 4 }}>
        <span className="section-label">Before any borrower sees this</span>
        {TASK_MAP.disclaimers.map((d) => <span key={d} className="small">{d}</span>)}
        <span className="small">State tasks stay internal until Sentinel (compliance) reviews them: they never go in a borrower&apos;s daily update.</span>
      </section>

      <section className="card" style={{ gap: 10 }}>
        <h2>Supabase</h2>
        {db.ok ? (
          <>
            <span className="small">{seeded.count ? `${seeded.count} templates loaded for schema ${seeded.version}.` : "The tables are there, but the task map hasn't been loaded yet."}</span>
            <SeedButton seeded={seeded.count > 0} />
          </>
        ) : <span className="small" style={{ color: "#7A4A00" }}>{db.why} Run supabase/migrations/20261130010000_loan_tasks.sql in the Supabase SQL editor, then load the task map here.</span>}
      </section>

      <section className="card" style={{ gap: 10 }}>
        <h2>Settings</h2>
        <SettingsForm settings={settings} canEdit={db.ok && session?.name === "Mark"} />
        <TargetsForm targets={targets} why={TARGET_WHY} canEdit={db.ok && (session?.name === "Mark" || session?.name === "Lorinn")} />
      </section>

      <section className="card" style={{ gap: 8 }}>
        <h2>Vesta stages and task phases</h2>
        <span className="small muted">UFF production stages (Nov 29, 2026). Canceled/Withdrawn and Declined stop the checklist except adverse action and record-keeping.</span>
        <div className="detail-grid">
          {VESTA_STAGES.map((v, i) => <span key={v.name} className="small"><strong>{i + 1}. {v.name}</strong>{v.who ? ` (${v.who})` : ""}: {v.phases.join(", ") || "after shipping"}</span>)}
        </div>
      </section>

      <section className="card" style={{ gap: 10 }}>
        <h2>States</h2>
        <div className="grid-auto" style={{ ["--min" as string]: "260px" }}>
          {TASK_MAP.states.map((s) => {
            const d = dev.get(s.code);
            const ta = s.authority === "temporary_authority";
            const soon = ta && s.ta_expires_no_later_than && s.ta_expires_no_later_than <= new Date(Date.now() + 30 * 86400_000).toISOString().slice(0, 10);
            return (
              <div key={s.code} className="card" style={{ gap: 4, padding: 12 }}>
                <div className="btn-row" style={{ justifyContent: "space-between" }}>
                  <strong>{s.name}</strong>
                  <span className={ta ? (soon || (s.ta_expires_no_later_than ?? "9") < today ? "pill attention" : "pill warn") : "pill ok"}>{authorityLabel(s.code)}</span>
                </div>
                {ta ? <span className="small">Since {s.effective_date}; ends no later than <strong>{s.ta_expires_no_later_than}</strong></span> : null}
                {d ? <span className="small muted">{d.closing_type} · {d.funding_type} funding · {d.security_instrument} · {d.state_task_ids.length} state tasks</span> : null}
                {d?.not_verified ? <span className="small" style={{ color: "#7A4A00" }}>Not verified: {d.not_verified}</span> : null}
              </div>
            );
          })}
        </div>
      </section>

      <section className="card" style={{ gap: 10 }}>
        <h2>Every task</h2>
        <TemplateBrowser />
      </section>
    </div>
  );
}
