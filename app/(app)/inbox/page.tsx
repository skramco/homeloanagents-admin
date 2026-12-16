import Link from "next/link";
import { DraftQueue, RecentList } from "@/components/DraftQueue";
import { loadLoans } from "@/lib/data";
import { buildDrafts } from "@/lib/drafts";
import { loadSavedReviews } from "@/lib/reviews";
import { sendInfo } from "@/lib/send";
import { loadSupportInbox } from "@/lib/support/inbox";
import { cookies } from "next/headers";
import { SESSION_COOKIE, verifySessionValue } from "@/lib/session";
import { canApprove, loadPlans, type BotPlan } from "@/lib/tasks/plans";
import { BOT_BY_ID, TEMPLATE_BY_ID } from "@/lib/tasks/map";
import { STAGE_TEMPLATE, STAGE_TASK_LABEL } from "@/lib/tasks/stage-move";
import { PlanQueue, type PlanView } from "@/components/tasks/PlanQueue";
import { CheckNewApps } from "@/components/CheckNewApps";
import { ArchiveList, type ListItem } from "@/components/ArchiveList";
import { archivedOnly, loadHidden, type ArchivedRow } from "@/lib/archive";

function archivedQuestion(r: ArchivedRow): ListItem {
  const s = (r.snapshot ?? {}) as { channel?: string; from?: string; at?: string; subject?: string | null; text?: string; match?: string };
  const text = s.text ? (s.text.length > 200 ? `${s.text.slice(0, 200)}…` : s.text) : "";
  return {
    id: r.item_id,
    label: r.label,
    title: s.from ? `${s.channel ?? "Message"} from ${s.from}` : r.label ?? "Question",
    sub: [s.subject, text].filter(Boolean).join(" · "),
    at: s.at,
    archivedBy: r.updated_by,
    archivedAt: r.updated_at,
  };
}

type Tab = "send" | "plans" | "questions" | "sent";
const TABS: { key: Tab; label: string; note: string }[] = [
  { key: "send", label: "To send", note: "The bots' messages: one daily update per borrower, with every open condition and what's due from them, and one email per real estate agent when something is due from the agent. Only switched-on bots add follow-ups. Nothing goes out until a person approves it." },
  { key: "plans", label: "Bot plans", note: "Before a bot changes anything in Vesta, it writes down exactly what it will do: each Vesta call with its values, and the Vesta user it acts as. Nothing runs until a person clicks OK. Approving a plan isn't a sign-off: tasks that need one still wait for it." },
  { key: "questions", label: "Questions", note: "Borrowers write or text support@homeloanagents.com. Each message is matched to a loan by the sender's email or phone, and the Concierge bot drafts an answer from that loan." },
  { key: "sent", label: "Sent", note: "Everything a person approved or rejected, newest first, with what happened when it was sent." },
];

export default async function InboxPage({ searchParams }: { searchParams: Promise<{ tab?: string; view?: string }> }) {
  const params = await searchParams;
  const tab: Tab = (params.tab as Tab) ?? "send";
  const active = TABS.find((t) => t.key === tab) ?? TABS[0];
  const nav = (
    <div className="btn-row" aria-label="Inbox sections">
      {TABS.map((t) => (
        <Link key={t.key} href={`/inbox?tab=${t.key}`} className="chip" aria-current={t.key === active.key ? "page" : undefined} aria-pressed={t.key === active.key}>
          {t.label}
        </Link>
      ))}
    </div>
  );
  const { loans } = await loadLoans();
  const loanNames = Object.fromEntries(loans.map((l) => [l.id, l.name]));

  if (active.key === "sent") {
    const saved = await loadSavedReviews([], 100);
    return (
      <div className="stack">
        <header className="page-head">
          <h1>Inbox</h1>
          <span className="muted">{active.note}</span>
        </header>
        {nav}
        <div className="card">
          {!saved.available ? <span className="muted">{saved.problem}</span> : saved.recent.length ? <RecentList recent={saved.recent} /> : <span className="muted">Nothing reviewed yet.</span>}
        </div>
      </div>
    );
  }

  if (active.key === "plans") {
    const [open, done, session] = await Promise.all([loadPlans({ open: true }), loadPlans({ open: false, limit: 30 }), verifySessionValue((await cookies()).get(SESSION_COOKIE)?.value)]);
    const view = (p: BotPlan): PlanView => ({
      ...p,
      loanName: loanNames[p.loan_ref] ?? p.loan_ref,
      task: TEMPLATE_BY_ID.get(p.template_id)?.task ?? (p.template_id === STAGE_TEMPLATE ? STAGE_TASK_LABEL : ""),
      botName: BOT_BY_ID.get(p.bot)?.name ?? p.bot,
      canApprove: Boolean(session && canApprove(session.name, p)),
    });
    return (
      <div className="stack">
        <header className="page-head">
          <h1>Inbox</h1>
          <span className="muted">{active.note}</span>
        </header>
        {nav}
        {open.available ? <PlanQueue open={open.plans.map(view)} recent={done.plans.map(view)} /> : <div className="card"><span className="muted">Bot plans need the Supabase migration 20261130020000_task_completion.sql.</span></div>}
      </div>
    );
  }

  if (active.key === "questions") {
    const [result, hidden] = await Promise.all([loadSupportInbox(loans), loadHidden("question")]);
    const archived = archivedOnly(hidden);
    const views = (
      <div className="btn-row" aria-label="Question views">
        <Link href="/inbox?tab=questions" className="chip sm" aria-pressed={params.view !== "archived"}>Open</Link>
        <Link href="/inbox?tab=questions&view=archived" className="chip sm" aria-pressed={params.view === "archived"}>Archived <strong>{archived.length}</strong></Link>
        {!hidden.available && hidden.problem ? <span className="small muted">Archiving isn&rsquo;t available yet. {hidden.problem}</span> : null}
      </div>
    );
    if (params.view === "archived") {
      return (
        <div className="stack">
          <header className="page-head">
            <h1>Inbox</h1>
            <span className="muted">Questions someone archived. Restore one to put it back in the inbox (if it&rsquo;s from the last 7 days). Delete hides it for good; the email or text stays in the support mailbox.</span>
          </header>
          {nav}
          {views}
          <ArchiveList kind="question" mode="archived" items={archived.map(archivedQuestion)} empty="No archived questions." />
        </div>
      );
    }
    const saved = await loadSavedReviews(result.drafts.map((d) => d.id));
    const status = (
      <div className="card" style={{ gap: 6 }}>
        <span className="section-label">Inboxes · last 7 days</span>
        {result.sources.map((s) => (
          <span key={s.name} className="small">
            <span className={s.error ? "pill attention" : s.configured ? "pill ok" : "pill muted"} style={{ marginRight: 8 }}>
              {s.error ? "Error" : s.configured ? `${s.count} message${s.count === 1 ? "" : "s"}` : "Not connected"}
            </span>
            {s.name}
            {s.name.startsWith("Email") ? ` (${result.mailbox})` : ""}
            {s.error ? `: ${s.error}` : ""}
            {s.skipped ? <span className="muted"> · {s.skipped} automated (DMARC reports, bounces, no-reply mail) left out</span> : null}
          </span>
        ))}
      </div>
    );
    return (
      <DraftQueue result={result} saved={saved} send={sendInfo()} loanNames={loanNames} title="Inbox" intro={active.note} nav={<>{nav}{views}</>} readiness={["Support reply"]} status={status} empty="No borrower questions waiting." archivable={hidden.available} />
    );
  }

  const result = await buildDrafts(loans);
  const saved = await loadSavedReviews(result.drafts.map((d) => d.id));
  return <DraftQueue result={result} saved={saved} send={sendInfo()} loanNames={loanNames} title="Inbox" intro={active.note} nav={<>{nav}<CheckNewApps /></>} readiness={["Daily update", "Agent follow-up"]} empty="Nothing waiting to send." />;
}
