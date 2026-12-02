import Link from "next/link";
import { cookies } from "next/headers";
import { NowRow } from "@/components/DecisionRow";
import { isMine, KIND_LABEL, loadDecisions, type DecisionKind } from "@/lib/decisions";
import { SESSION_COOKIE, verifySessionValue } from "@/lib/session";

/**
 * Decisions: every message, bot plan, sign-off, fact, escalation and stuck loan that needs a
 * person, in one list with an owner and an age. Oldest past SLA first.
 */
const KINDS: DecisionKind[] = ["question", "batch", "plan", "signoff", "fact", "person", "escalation", "stuck", "failed_send"];

export default async function DecisionsPage({ searchParams }: { searchParams: Promise<{ kind?: string; who?: string }> }) {
  const sp = await searchParams;
  const session = await verifySessionValue((await cookies()).get(SESSION_COOKIE)?.value);
  const me = session?.name ?? "Mark";
  const who = sp.who === "mine" ? "mine" : "everyone";
  const kind = KINDS.find((k) => k === sp.kind) ?? null;
  const d = await loadDecisions();
  const scoped = who === "mine" ? d.items.filter((i) => isMine(i, me)) : d.items;
  const shown = kind ? scoped.filter((i) => i.kind === kind) : scoped;
  const href = (o: { kind?: string | null; who?: string }) => {
    const p = new URLSearchParams();
    const k = o.kind === undefined ? kind : o.kind;
    const w = o.who ?? who;
    if (k) p.set("kind", k);
    if (w === "mine") p.set("who", "mine");
    const s = p.toString();
    return `/decisions${s ? `?${s}` : ""}`;
  };
  return (
    <div className="stack" style={{ gap: 18 }}>
      <header className="page-head">
        <h1>Decisions</h1>
        <span className="muted">Everything waiting on a person, in one list. Items past the {d.slaHours}-hour SLA sort to the top, then hard gates, then the oldest.</span>
      </header>
      {d.problems.length ? <div className="banner warn">{d.problems.join(" · ")}</div> : null}
      <div className="btn-row" aria-label="Whose work">
        <Link href={href({ who: "everyone" })} className="chip" aria-pressed={who === "everyone"}>Everyone</Link>
        <Link href={href({ who: "mine" })} className="chip" aria-pressed={who === "mine"}>Mine ({me})</Link>
      </div>
      <div className="btn-row" aria-label="Kinds">
        <Link href={href({ kind: null })} className="chip" aria-pressed={!kind}>All <strong>{scoped.length}</strong></Link>
        {KINDS.map((k) => {
          const n = scoped.filter((i) => i.kind === k).length;
          return n ? <Link key={k} href={href({ kind: k })} className="chip" aria-pressed={kind === k}>{KIND_LABEL[k]} <strong>{n}</strong></Link> : null;
        })}
      </div>
      <section className="card" style={{ gap: 4 }}>
        <span className="section-label">{kind ? KIND_LABEL[kind] : "Everything"} · {shown.length}</span>
        {shown.length === 0 ? <span className="muted small">Nothing waiting here.</span> : null}
        {shown.map((i) => <NowRow key={i.id} i={i} />)}
      </section>
    </div>
  );
}
