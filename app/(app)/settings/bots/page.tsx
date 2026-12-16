import Link from "next/link";
import { activeLoan } from "@/lib/tasks/stages";
import { loadLoans } from "@/lib/data";
import { grokConfigured } from "@/lib/grok";
import { loadActivity, supabaseConfigured, type TaskStats } from "@/lib/reviews";
import { sendingEnabled } from "@/lib/send";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { cookies } from "next/headers";
import { SESSION_COOKIE, verifySessionValue } from "@/lib/session";
import { BotManager, type BotCard } from "@/components/tasks/BotManager";
import { CLEARED } from "@/lib/tasks/engine";
import { BOTS as TASK_BOTS } from "@/lib/tasks/map";
import { openItems, pipelineChecklists } from "@/lib/tasks/service";
import { loadBotSettings } from "@/lib/tasks/store";
import { AGENT_ASK } from "@/lib/tasks/runner";
import { BOT_BY_ID, TEMPLATE_BY_ID } from "@/lib/tasks/map";
import { levelOf, loadLadder, loadScores, qualifies, rate, LEVEL_LABEL, LEVEL_NOTE, BAR } from "@/lib/autonomy";
import { LadderTable, type LadderRow } from "@/components/LadderTable";
import { STAGE_TEMPLATE, STAGE_TASK_LABEL } from "@/lib/tasks/stage-move";

/** Vesta webhook events received in the last 24 hours, or why we can't tell. */
async function webhookCount(): Promise<{ count: number | null; note: string }> {
  if (!process.env.VESTA_WEBHOOK_SECRET) return { count: null, note: "Not switched on (VESTA_WEBHOOK_SECRET)" };
  if (!supabaseConfigured()) return { count: null, note: "Supabase isn't set up" };
  const since = new Date(Date.now() - 86400_000).toISOString();
  const r = await getSupabaseAdmin().from("vesta_webhook_events").select("id", { count: "exact", head: true }).gte("received_at", since);
  if (r.error) return { count: null, note: "The vesta_webhook_events table isn't in Supabase yet" };
  return { count: r.count ?? 0, note: "HLA loan events in the last 24 hours" };
}

const pct = (t?: TaskStats) => (t && t.reviewed ? `${Math.round((t.approvedAsWritten / t.reviewed) * 100)}%` : "—");
const when = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "Never";

function TaskLine({ label, t }: { label: string; t?: TaskStats }) {
  return (
    <div className="small" style={{ display: "flex", flexWrap: "wrap", gap: "4px 16px" }}>
      <strong style={{ minWidth: 140 }}>{label}</strong>
      <span><strong>{t?.sent ?? 0}</strong> sent</span>
      <span><strong>{pct(t)}</strong> approved as written</span>
      {t?.failed ? <span style={{ color: "#A3261B" }}>{t.failed} failed</span> : null}
      {t?.held ? <span style={{ color: "#7A4A00" }}>{t.held} held</span> : null}
      <span className="muted">Last: {when(t?.last)}</span>
    </div>
  );
}

export default async function BotsPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const tab = (await searchParams).tab === "console" ? "console" : "setup";
  const [{ loans, liveCount, liveError }, activity, hooks, botSettings, session, ladder, scored] = await Promise.all([
    loadLoans(),
    loadActivity(),
    webhookCount(),
    loadBotSettings(),
    verifySessionValue((await cookies()).get(SESSION_COOKIE)?.value),
    loadLadder(),
    loadScores({ bot: (id) => BOT_BY_ID.get(id)?.name ?? id, task: (id) => TEMPLATE_BY_ID.get(id)?.task ?? (id === STAGE_TEMPLATE ? STAGE_TASK_LABEL : id) }),
  ]);
  const me = session?.name ?? "";
  const byKey = new Map(scored.scores.map((x) => [x.key, x]));
  for (const key of Object.keys(ladder.levels)) if (!byKey.has(key)) byKey.set(key, { key, label: key.replace(/^msg:/, "").replace(/^plan:/, ""), kind: key.startsWith("msg:") ? "message" : "plan", reviewed: 0, clean: 0, edited: 0, rejected: 0, failed: 0, recent: [], categories: {}, last: null });
  const ladderRows: LadderRow[] = Array.from(byKey.values()).map((x) => {
    const e = ladder.levels[x.key];
    const q = qualifies(x);
    return {
      key: x.key,
      kind: x.kind,
      label: x.label,
      level: levelOf(ladder, x.key),
      levelBy: e?.by ?? null,
      levelAt: e?.at ?? null,
      levelWhy: e?.why ?? null,
      reviewed: x.reviewed,
      ratePct: x.reviewed ? Math.round(rate(x) * 100) : null,
      recent: x.recent.slice(0, 10),
      reasons: Object.entries({ ...x.categories, ...(x.edited ? { Edited: x.edited } : {}), ...(x.failed ? { "Failed in Vesta": x.failed } : {}) }).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, n]) => `${k} ${n}`),
      qualifies: q.ok,
      why: q.why,
    };
  });
  const { byLoan, db } = await pipelineChecklists(loans);
  const items = openItems(loans, byLoan);
  const taskBots: BotCard[] = TASK_BOTS.map((b) => {
    const mine = items.filter((i) => i.x.t.owner_bot === b.id && !CLEARED.includes(i.x.status));
    const st = botSettings.get(b.id);
    return {
      id: b.id,
      name: b.name,
      owns: b.owns,
      supervisor: b.human_supervisor,
      taskCount: b.task_ids.length,
      open: mine.length,
      ready: mine.filter((i) => i.x.status === "ready").length,
      late: mine.filter((i) => i.x.late).length,
      needsHuman: mine.filter((i) => i.x.status === "needs_human").length,
      followUps: mine.filter((i) => i.x.nudge?.dueNow && (i.x.nudge.ask || (AGENT_ASK[i.x.t.id] && i.x.t.states === "ALL"))).length,
      settings: { enabled: st?.enabled ?? false, autonomy: st?.autonomy ?? "draft", sender_email: st?.sender_email ?? null, notes: st?.notes ?? null, vesta_user_id: st?.vesta_user_id ?? null, vesta_user_name: st?.vesta_user_name ?? null, vesta_prod_user_id: st?.vesta_prod_user_id ?? null, vesta_prod_user_name: st?.vesta_prod_user_name ?? null, updated_by: st?.updated_by ?? null, updated_at: st?.updated_at ?? null },
    };
  });
  const active = loans.filter((l) => activeLoan(l)).length;
  const grok = grokConfigured();
  const bots = [
    {
      name: "Concierge",
      engine: "Grok",
      live: grok,
      does: "Writes each borrower one daily update (where the loan is, every open condition and exactly what to send, what's next) and answers questions sent to support@ by email or text.",
      cant: "Send anything without a person's approval, or mention rates, locks, fees or payments without Mark.",
      body: (
        <>
          <span className="small muted">Working {active} active loan{active === 1 ? "" : "s"}. Last 30 days:</span>
          <TaskLine label="Daily updates" t={activity.byTask["Daily update"]} />
          <TaskLine label="Support replies" t={activity.byTask["Support reply"]} />
          {activity.byTask["Condition request"] ? <TaskLine label="Condition emails (old)" t={activity.byTask["Condition request"]} /> : null}
        </>
      ),
      href: "/inbox",
    },
    {
      name: "Compliance monitor",
      engine: "Rules",
      live: true,
      does: "Checks every draft and every edit. Anything about a rate, APR, points, payment or lock goes to Mark. An email can't go out without the NMLS and Equal Housing footer, and only Borrower conditions are ever shared.",
      cant: "Be switched off.",
      body: <span className="small muted">Runs on each draft as it’s written and again when it’s approved.</span>,
      href: "/inbox",
    },
    {
      name: "Voice agent",
      engine: "Grok (xAI voice)",
      live: !liveError,
      does: "Answers calls on the HomeLoanAgents line, announces recording, and logs each call with a summary. Callers are matched to a loan by phone number.",
      cant: "Quote rates or take an application over the phone.",
      body: <span className="small muted">{liveError ? `Couldn't load calls: ${liveError}` : `${liveCount} call${liveCount === 1 ? "" : "s"} logged.`}</span>,
      href: "/loans",
    },
    {
      name: "Vesta watcher",
      engine: "Webhooks",
      live: hooks.count !== null,
      does: "Receives Vesta's loan change events for HomeLoanAgents loans only, so the bots act on what changed.",
      cant: "Change anything in Vesta.",
      body: <span className="small muted">{hooks.count !== null ? `${hooks.count} ${hooks.note}` : hooks.note}</span>,
      href: "/loans",
    },
  ];
  return (
    <div className="stack" style={{ gap: 20 }}>
      <header className="page-head">
        <Link href="/settings" className="btn link" style={{ paddingLeft: 0, textDecoration: "none" }}>Back to settings</Link>
        <h1>Bots</h1>
        <span className="muted">Switch each bot on and give it the Vesta user it acts as. Then &quot;Do it&quot; and &quot;Always&quot; on a loan&apos;s tasks can use it.</span>
      </header>
      <div className="btn-row" aria-label="Bots view">
        <Link href="/settings/bots" className="chip" aria-pressed={tab === "setup"}>Setup</Link>
        <Link href="/settings/bots?tab=console" className="chip" aria-pressed={tab === "console"}>How they&apos;re doing</Link>
      </div>
      {tab === "console" ? (
        <section className="card" style={{ gap: 10 }}>
          <span className="section-label">Autonomy ladder</span>
          <span className="small muted">
            Every message type and kind of Vesta plan starts at <strong>{LEVEL_LABEL.single}</strong>: {LEVEL_NOTE.single} Once it has {BAR.minReviewed} reviews in 30 days, {BAR.minRate * 100}% right as written and none of the last {BAR.lastClean} changed, Mark can move it to <strong>{LEVEL_LABEL.batch}</strong>: {LEVEL_NOTE.batch} A rejected message or plan, or a plan that fails in Vesta, also steps it back. There is no automatic rung.
          </span>
          {!ladder.available ? <div className="banner warn">The ladder can&apos;t be saved yet: {ladder.why}</div> : null}
          <LadderTable rows={ladderRows} me={me} />
          {ladder.history.length ? (
            <details>
              <summary className="small">Ladder changes · {ladder.history.length}</summary>
              <div className="stack" style={{ gap: 4, marginTop: 6 }}>
                {ladder.history.slice(0, 20).map((h, i) => (
                  <span key={i} className="small">{when(h.at)} · <strong>{byKey.get(h.key)?.label ?? h.key}</strong>: {LEVEL_LABEL[h.from]} → {LEVEL_LABEL[h.to]} by {h.by}. {h.why}</span>
                ))}
              </div>
            </details>
          ) : null}
        </section>
      ) : null}
      {tab === "setup" ? <section className="stack" style={{ gap: 10 }}>
        <div className="page-head">
          <h2 style={{ fontSize: 18 }}>Loan bots · {TASK_BOTS.length}</h2>
          <span className="small muted">From the HomeLoanAgents task map. Each bot owns its tasks on every loan and does the work in Vesta. Every bot starts off; switch one on when you&apos;re ready for it. Counts are open tasks across active loans.</span>
        </div>
        {!db.ok ? <div className="banner warn">Bot settings can&apos;t be saved yet: {db.why}</div> : null}
        <BotManager bots={taskBots} canEdit={session?.name === "Mark" || session?.name === "Lorinn"} saved={db.ok} />
      </section> : null}
      <h2 style={{ fontSize: 18 }}>Messaging bots</h2>
      <div className="grid-auto" style={{ ["--min" as string]: "320px" }}>
        {bots.map((b) => (
          <div key={b.name} className="card" style={{ gap: 8 }}>
            <div className="btn-row" style={{ justifyContent: "space-between", alignItems: "center" }}>
              <span style={{ fontWeight: 700, fontSize: 15 }}>
                {b.name} <span className="ai-tag" style={{ marginLeft: 6 }}>{b.engine}</span>
              </span>
              <span className={b.live ? "pill ok" : "pill muted"}>{b.live ? "Live" : "Off"}</span>
            </div>
            <span style={{ fontSize: 13, color: "var(--ink-700)" }}>{b.does}</span>
            <span className="small" style={{ color: "#A3261B" }}><strong>Can’t:</strong> {b.cant}</span>
            {b.body}
            <Link href={b.href} className="small">Open {b.href === "/inbox" ? "Inbox" : "Loans"}</Link>
          </div>
        ))}
      </div>
      <section className="card" style={{ gap: 6 }}>
        <span className="section-label">House rules</span>
        <span className="small">Pilot in CA, TX and FL. A person reads every outbound message before it goes out{sendingEnabled() ? "" : " (sending is switched off right now)"}.</span>
        <span className="small">Each borrower gets at most one email a day: the daily update carries every open condition. Texts are used only to reply.</span>
        <span className="small">Anything with a rate, APR, points, payment or lock needs Mark. Every call announces recording.</span>
        {!activity.available ? <span className="small" style={{ color: "#7A4A00" }}>Review history isn’t available (Supabase outbound_messages), so the numbers above are empty.</span> : null}
      </section>
    </div>
  );
}
