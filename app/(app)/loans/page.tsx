import { PipelineView, type PipelineRow } from "@/components/PipelineView";
import { loadLoans, supabaseConfigured } from "@/lib/data";
import { loadOverview } from "@/lib/overview";
import { stageProgress } from "@/lib/tasks/stages";
import { ROLES } from "@/lib/sample-data";
import { RefreshPipeline } from "@/components/RefreshPipeline";
import { CheckNewApps } from "@/components/CheckNewApps";

export default async function PipelinePage() {
  const [{ liveCount, liveError, vesta }, ov] = await Promise.all([loadLoans(), loadOverview()]);
  const env = vesta.env.toUpperCase();
  const rows: PipelineRow[] = ov.loans.map((l) => {
    const info = ov.byLoan.get(l.id);
    const sp = info ? stageProgress(info.tasks, l.vestaStage) : null;
    return {
      loan: l,
      aging: ov.aging.get(l.id) ?? null,
      tasks: info && sp
        ? { summary: info.summary, stageIndex: sp.current, offPath: sp.offPath, behind: sp.stages.filter((x) => x.state === "behind").map((x) => x.stage.name), stageStates: sp.stages.map((x) => x.state) }
        : null,
    };
  });
  return (
    <>
      {vesta.error ? (
        <div className="banner warn">No Vesta loans: {vesta.error} <RefreshPipeline syncedAt={null} /></div>
      ) : (
        <div className="banner">
          <span className="live-dot" /> {vesta.loans.length}
          {vesta.total !== null && vesta.total > vesta.loans.length ? ` of ${vesta.total}` : ""} loan file{vesta.loans.length === 1 ? "" : "s"} from Vesta {env}.
          {liveError ? ` Voice-agent leads couldn't load (${liveError}).` : supabaseConfigured() ? <> {liveCount} voice-agent lead{liveCount === 1 ? "" : "s"}.</> : null}{" "}
          <RefreshPipeline syncedAt={vesta.syncedAt ?? null} />
          <CheckNewApps />
        </div>
      )}
      <PipelineView rows={rows} trackingNote={ov.tracking.available ? null : ov.tracking.why} owners={ROLES} />
    </>
  );
}
