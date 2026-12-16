import { loadOverview } from "@/lib/overview";
import { loadReports } from "@/lib/reports";
import { loadScores, rate } from "@/lib/autonomy";
import { BOT_BY_ID, TEMPLATE_BY_ID } from "@/lib/tasks/map";
import { currentVestaEnv } from "@/lib/vesta/config";
import { buildDigest } from "@/lib/digest";
import { STAGE_TEMPLATE, STAGE_TASK_LABEL } from "@/lib/tasks/stage-move";

/**
 * Reports: are loans moving, are decisions waiting, how much did bots and people get done, and
 * where do borrowers get confused. Reads Supabase only.
 */
export default async function ReportsPage() {
  const env = await currentVestaEnv();
  const ov = await loadOverview();
  const [r, scored, digest] = await Promise.all([loadReports(env, ov.targets.stages), loadScores({ bot: (id) => BOT_BY_ID.get(id)?.name ?? id, task: (id) => TEMPLATE_BY_ID.get(id)?.task ?? (id === STAGE_TEMPLATE ? STAGE_TASK_LABEL : id) }), buildDigest(env)]);
  const active = Array.from(ov.aging.values()).filter((a) => a.active);
  const owners = new Map<string, { loans: number; stuck: number }>();
  for (const a of active) {
    const o = owners.get(a.owner) ?? { loans: 0, stuck: 0 };
    o.loans += 1;
    if (a.stuck) o.stuck += 1;
    owners.set(a.owner, o);
  }
  const maxDay = Math.max(1, ...r.days.map((d) => d.tasksDone));
  const hrs = (h: number | null) => (h === null ? "—" : h < 1 ? `${Math.round(h * 60)} min` : h < 48 ? `${h.toFixed(1)} h` : `${(h / 24).toFixed(1)} days`);
  const dayLabel = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });

  return (
    <div className="stack" style={{ gap: 20 }}>
      <header className="page-head">
        <h1>Reports</h1>
        <span className="muted">Are loans moving, how long decisions wait, what got done and by whom, and where borrowers get confused. {env === "prod" ? "PROD" : "BETA"} data.</span>
      </header>
      {r.problems.length ? <div className="banner warn">{r.problems.join(" · ")}</div> : null}

      <div className="grid-auto">
        <div className="kpi"><span className="kpi-label">Active loans</span><span className="kpi-value">{active.length}</span><span className="small muted">{active.filter((a) => a.stuck).length} stuck right now</span></div>
        <div className="kpi"><span className="kpi-label">Tasks done, {r.days.length} days</span><span className="kpi-value">{r.days.reduce((n, d) => n + d.tasksDone, 0)}</span><span className="small muted">{r.days.reduce((n, d) => n + d.byBot, 0)} by bots · {r.days.reduce((n, d) => n + d.byPerson, 0)} by people · {r.days.reduce((n, d) => n + d.byVesta, 0)} seen in Vesta</span></div>
        <div className="kpi"><span className="kpi-label">Messages reviewed, {r.days.length} days</span><span className="kpi-value">{r.days.reduce((n, d) => n + d.reviewed, 0)}</span><span className="small muted">{r.days.reduce((n, d) => n + d.sent, 0)} sent · {r.days.reduce((n, d) => n + d.rejected, 0)} rejected</span></div>
        {r.waits.map((w) => (
          <div key={w.label} className="kpi"><span className="kpi-label">{w.label}</span><span className="kpi-value">{hrs(w.medianHours)}</span><span className="small muted">Median of {w.count} · slowest tenth {hrs(w.p90Hours)}</span></div>
        ))}
      </div>

      <section className="card" style={{ gap: 6 }}>
        <span className="section-label">Days per stage · loans that left a stage in the last 90 days · business days</span>
        <div className="trow report head small muted"><span>Stage</span><span>Loans</span><span>Median</span><span>Slowest tenth</span><span>Target</span><span>Over target</span></div>
        {r.stages.map((s) => (
          <div key={s.stage} className="trow report small">
            <strong>{s.stage}</strong>
            <span>{s.count}{s.estimated ? <span className="muted"> ({s.estimated} estimated start)</span> : null}</span>
            <span style={{ color: s.median !== null && s.target !== null && s.median > s.target ? "#A3261B" : undefined }}>{s.median ?? "—"}</span>
            <span>{s.p90 ?? "—"}</span>
            <span>{s.target ?? "—"}</span>
            <span>{s.count ? `${s.over} (${Math.round((s.over / s.count) * 100)}%)` : "—"}</span>
          </div>
        ))}
        {r.stages.every((s) => !s.count) ? <span className="small muted">No finished stages yet. Days per stage fill in as loans move after the tracking migration runs.</span> : null}
      </section>

      <section className="card" style={{ gap: 6 }}>
        <span className="section-label">Each day · tasks done and messages reviewed</span>
        {r.days.map((d) => (
          <div key={d.day} className="btn-row small" style={{ alignItems: "center", gap: 10 }}>
            <span style={{ width: 110 }}>{dayLabel(d.day)}</span>
            <span className="age-bar" style={{ width: 220 }} title={`${d.byBot} by bots, ${d.byPerson} by people, ${d.byVesta} seen in Vesta`}>
              <i className="ok" style={{ width: `${(d.byBot / maxDay) * 100}%` }} />
              <i className="near" style={{ width: `${(d.byPerson / maxDay) * 100}%` }} />
              <i style={{ width: `${(d.byVesta / maxDay) * 100}%`, background: "#8AA4C8" }} />
            </span>
            <span style={{ width: 70 }}><strong>{d.tasksDone}</strong> tasks</span>
            <span className="muted">{d.reviewed} reviewed · {d.sent} sent · {d.rejected} rejected</span>
          </div>
        ))}
        <span className="small muted">Bar: green by bots, amber by people, blue seen done in Vesta.</span>
      </section>

      <div className="grid-auto" style={{ ["--min" as string]: "360px" }}>
        <section className="card" style={{ gap: 6 }}>
          <span className="section-label">Workload by owner</span>
          {Array.from(owners.entries()).sort((a, b) => b[1].loans - a[1].loans).map(([who, o]) => (
            <span key={who} className="small"><strong>{who}</strong>: {o.loans} loan{o.loans === 1 ? "" : "s"}{o.stuck ? <span style={{ color: "#7A4A00" }}> · {o.stuck} stuck</span> : null}</span>
          ))}
          {!owners.size ? <span className="small muted">No active loans.</span> : null}
        </section>

        <section className="card" style={{ gap: 6 }}>
          <span className="section-label">Bot accuracy · last 30 days · right as written</span>
          {scored.scores.slice(0, 12).map((s) => (
            <span key={s.key} className="small"><strong>{s.label}</strong>: {Math.round(rate(s) * 100)}% of {s.reviewed}{s.edited ? ` · ${s.edited} edited` : ""}{s.rejected ? ` · ${s.rejected} rejected` : ""}{s.failed ? ` · ${s.failed} failed` : ""}</span>
          ))}
          {!scored.scores.length ? <span className="small muted">No reviews yet.</span> : null}
        </section>
      </div>

      <section className="card" style={{ gap: 6 }}>
        <span className="section-label">Borrower replies after our messages · last 30 days</span>
        <span className="small muted">Each borrower reply is credited to the last message we sent that loan. A reply reads as confused when it says things like &ldquo;I already sent that&rdquo;, &ldquo;which document?&rdquo; or &ldquo;I don&apos;t understand&rdquo;.</span>
        {r.confusion.map((c) => (
          <div key={c.taskType} className="stack small" style={{ gap: 2 }}>
            <span><strong>{c.taskType}</strong>: {c.replies} repl{c.replies === 1 ? "y" : "ies"}, <span style={{ color: c.confused ? "#A3261B" : undefined }}>{c.confused} confused</span>{Object.keys(c.labels).length ? ` (${Object.entries(c.labels).map(([k, n]) => `${k} ${n}`).join(", ")})` : ""}</span>
            {c.examples.map((e, i) => <span key={i} className="muted">“{e.text}” · {e.label}</span>)}
          </div>
        ))}
        {!r.confusion.length ? <span className="small muted">No borrower replies matched to our messages yet.</span> : null}
      </section>

      <section className="card" style={{ gap: 6 }}>
        <span className="section-label">Daily digest · every day at 7 AM Pacific</span>
        <span className="small muted">{digest.blocked ?? `Goes to ${digest.to.join(", ")}.`} Staff only: addresses outside the staff domains are left out.</span>
        <details>
          <summary className="small">Preview today&apos;s digest: {digest.subject}</summary>
          <pre className="small" style={{ whiteSpace: "pre-wrap", fontFamily: "inherit", marginTop: 8 }}>{digest.text}</pre>
        </details>
      </section>
    </div>
  );
}
