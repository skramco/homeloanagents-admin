import Link from "next/link";
import { ArchiveList, type ListItem } from "@/components/ArchiveList";
import { loadLeadsForManager, type ManagedLead } from "@/lib/data";

export const dynamic = "force-dynamic";

function toItem(m: ManagedLead, archived: boolean): ListItem {
  const r = m.row;
  const name = r.name?.trim() || r.phone || "Unknown caller";
  const contact = [r.phone, r.email].filter(Boolean).join(" · ");
  const summary = r.summary ? (r.summary.length > 160 ? `${r.summary.slice(0, 160)}…` : r.summary) : "";
  return {
    id: r.id,
    label: name,
    title: name,
    sub: [contact, summary].filter(Boolean).join(" · ") || "No contact details captured",
    at: r.created_at,
    href: archived ? undefined : `/loans/call-${r.id}`,
    archivedBy: m.archivedBy,
    archivedAt: m.archivedAt,
  };
}

export default async function LeadsPage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const view = (await searchParams).view === "archived" ? "archived" : "active";
  const { active, archived, hidden, error } = await loadLeadsForManager();
  const list = view === "archived" ? archived : active;
  return (
    <div className="stack">
      <header className="page-head">
        <h1>Leads</h1>
        <span className="muted">
          Voice-agent leads. Archive the ones you don&rsquo;t need to see: they leave Loans, Today and the inbox matching, and you can restore them any time. Delete hides a lead for good; the record is kept for retention. Every change is logged with who made it.
        </span>
      </header>
      <div className="btn-row" aria-label="Lead views">
        <Link href="/leads" className="chip" aria-pressed={view === "active"} aria-current={view === "active" ? "page" : undefined}>Active <strong>{active.length}</strong></Link>
        <Link href="/leads?view=archived" className="chip" aria-pressed={view === "archived"} aria-current={view === "archived" ? "page" : undefined}>Archived <strong>{archived.length}</strong></Link>
        <Link href="/loans" className="btn link">Back to Pipeline</Link>
      </div>
      {error ? <div className="banner warn">Couldn&rsquo;t load leads: {error}</div> : null}
      {!hidden.available && hidden.problem ? <div className="banner warn">Archiving isn&rsquo;t available yet. {hidden.problem}</div> : null}
      <ArchiveList
        key={view}
        kind="lead"
        mode={view}
        items={list.map((m) => toItem(m, view === "archived"))}
        empty={view === "archived" ? "No archived leads." : "No active leads."}
      />
    </div>
  );
}
