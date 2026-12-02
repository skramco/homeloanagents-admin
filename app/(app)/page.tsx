import Link from "next/link";
import { cookies } from "next/headers";
import { Suspense } from "react";
import { ageText } from "@/lib/aging";
import { isMine, loadDecisions } from "@/lib/decisions";
import { NowRow } from "@/components/DecisionRow";
import { loadOverview } from "@/lib/overview";
import { SESSION_COOKIE, verifySessionValue } from "@/lib/session";
import { MIGRATION_NOTE } from "@/lib/tracking";

/**
 * Command center: is anything wrong? One line says how many things need you and how long the
 * oldest has waited; below it, every item waiting on a person, oldest past SLA first, with an
 * owner and an age. Nothing is cut off: the list shows its full count.
 */
export default async function CommandCenter({ searchParams }: { searchParams: Promise<{ who?: string; all?: string }> }) {
  const sp = await searchParams;
  const session = await verifySessionValue((await cookies()).get(SESSION_COOKIE)?.value);
  const me = session?.name ?? "Mark";
  const who = sp.who === "everyone" ? "everyone" : "mine";
  return (
    <div className="stack" style={{ gap: 20 }}>
      <Suspense fallback={<Head title="Checking every loan…" sub="Reading the pipeline, tasks, plans and messages." />}>
        <Body me={me} who={who} all={sp.all === "1"} />
      </Suspense>
    </div>
  );
}

function Head({ title, sub }: { title: string; sub: string }) {
  return (
    <header className="page-head">
      <span className="small muted mono">Command center</span>
      <h1 className="headline">{title}</h1>
      <span className="muted">{sub}</span>
    </header>
  );
}

const LIMIT = 25;

async function Body({ me, who, all }: { me: string; who: "mine" | "everyone"; all: boolean }) {
  const [ov, d] = await Promise.all([loadOverview(), loadDecisions()]);
  const active = Array.from(ov.aging.values()).filter((a) => a.active);
  const scope = who === "mine" ? d.items.filter((i) => isMine(i, me)) : d.items;
  const needs = scope.filter((i) => i.kind !== "batch");
  const batches = d.items.filter((i) => i.kind === "batch");
  const oldest = needs.map((i) => i.at).filter((x): x is string => Boolean(x)).sort()[0] ?? null;
  const past = needs.filter((i) => i.overSla).length;
  const stuck = active.filter((a) => a.stuck).length;
  const soonGates = active.filter((a) => a.lateHardGates > 0).length;
  const locks = active.filter((a) => a.lockDays !== null && a.lockDays >= 0 && a.lockDays <= 5).length;
  const closings = active.filter((a) => a.closeDays !== null && a.closeDays >= 0 && a.closeDays <= 5).length;
  const failed = d.items.filter((i) => i.kind === "failed_send").length;
  const decisions = d.items.filter((i) => !["stuck", "failed_send"].includes(i.kind));

  const title = needs.length === 0
    ? `All clear${who === "mine" ? ` for ${me}` : ""}: nothing late, stuck or waiting on you.`
    : `${needs.length} thing${needs.length === 1 ? "" : "s"} need${needs.length === 1 ? "s" : ""} ${who === "mine" ? "you" : "a person"}.${oldest ? ` The oldest has waited ${ageText(oldest)}.` : ""}`;
  const sub = `${active.length} active loan${active.length === 1 ? "" : "s"} · ${stuck} stuck · ${past} past the ${d.slaHours}-hour decision SLA · ${failed} failed send${failed === 1 ? "" : "s"}`;
  const shown = all ? needs : needs.slice(0, LIMIT);
  const q = (o: Record<string, string>) => `/?${new URLSearchParams({ ...(who === "everyone" ? { who: "everyone" } : {}), ...(all ? { all: "1" } : {}), ...o }).toString()}`;

  return (
    <>
      <div className="btn-row" style={{ justifyContent: "space-between", alignItems: "flex-end" }}>
        <Head title={title} sub={sub} />
        <div className="btn-row" aria-label="Whose work">
          <Link href={q({ who: "mine" }).replace("who=mine", "")} className="chip" aria-pressed={who === "mine"}>Mine ({me})</Link>
          <Link href={q({ who: "everyone" })} className="chip" aria-pressed={who === "everyone"}>Everyone</Link>
        </div>
      </div>
      {!ov.tracking.available ? <div className="banner warn">{ov.tracking.why ?? MIGRATION_NOTE} Until then, stuck loans are judged only by how long tasks have waited.</div> : null}
      {d.problems.length ? <div className="banner warn">{d.problems.join(" · ")}</div> : null}

      <div className="grid-auto">
        <Link href="/decisions" className="kpi">
          <span className="kpi-label">Decisions waiting</span>
          <span className="kpi-value" style={{ color: decisions.some((i) => i.overSla) ? "#A3261B" : decisions.length ? "#7A4A00" : "var(--emerald-800)" }}>{decisions.filter((i) => i.kind !== "batch").length + batches.reduce((n, b) => n + (b.count ?? 0), 0)}</span>
          <span className="small muted">{decisions.filter((i) => i.overSla).length} past SLA · {batches.reduce((n, b) => n + (b.count ?? 0), 0)} messages in {batches.length} batch{batches.length === 1 ? "" : "es"}</span>
        </Link>
        <Link href="/loans?view=stuck" className="kpi">
          <span className="kpi-label">Stuck loans</span>
          <span className="kpi-value" style={{ color: stuck ? "#7A4A00" : "var(--emerald-800)" }}>{stuck}</span>
          <span className="small muted">In a stage, or waiting on someone, longer than its target</span>
        </Link>
        <Link href="/loans" className="kpi">
          <span className="kpi-label">Deadlines, next 5 business days</span>
          <span className="kpi-value">{soonGates + locks + closings}</span>
          <span className="small muted">{soonGates} late hard gate{soonGates === 1 ? "" : "s"} · {locks} lock{locks === 1 ? "" : "s"} expiring · {closings} closing{closings === 1 ? "" : "s"}</span>
        </Link>
        <Link href="/bots" className="kpi">
          <span className="kpi-label">Bot problems</span>
          <span className="kpi-value" style={{ color: failed ? "#A3261B" : "var(--emerald-800)" }}>{failed}</span>
          <span className="small muted">Messages that didn&apos;t go out</span>
        </Link>
      </div>

      <section className="card" style={{ gap: 4 }}>
        <div className="btn-row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
          <span className="section-label">Needs {who === "mine" ? "you" : "a person"} now · oldest past SLA first · {shown.length} of {needs.length}</span>
          {needs.length > LIMIT ? <Link href={all ? q({}).replace("all=1", "") : q({ all: "1" })} className="small">{all ? "Show the first 25" : `Show all ${needs.length}`}</Link> : null}
        </div>
        {needs.length === 0 ? <span className="muted small">Nothing is waiting{who === "mine" ? " on you" : ""}. Bots are working the rest.</span> : null}
        {shown.map((i) => <NowRow key={i.id} i={i} />)}
      </section>

      {batches.length ? (
        <section className="card" style={{ gap: 8 }}>
          <span className="section-label">Message batches ready for review</span>
          {batches.map((b) => (
            <div key={b.id} className="btn-row" style={{ justifyContent: "space-between", alignItems: "center" }}>
              <span className="small"><strong>{b.loanName}</strong> · {b.title}</span>
              <Link href={b.href} className="btn">{b.action}</Link>
            </div>
          ))}
        </section>
      ) : null}
    </>
  );
}
