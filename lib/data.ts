// Server-side only: uses the Supabase service role key.
import { cache } from "react";
import { after } from "next/server";
import { saveHlaLoans } from "./hla-loans";
import type { VestaEnv } from "./vesta/config";
import type { Loan } from "./types";
import { loadVestaPipelineFor, type VestaPipelineResult } from "./vesta/pipeline";
import { loadSyncedPipeline } from "./vesta/sync";
import { currentVestaEnv } from "./vesta/config";
import { getSupabaseAdmin, type CallLeadRow } from "./supabase/admin";
import { loadHidden, type HiddenItems } from "./archive";

export function supabaseConfigured(): boolean {
  return Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

function shortDate(iso: string): string {
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "America/Los_Angeles" }).format(new Date(iso));
}

function shortTime(iso: string): string {
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/Los_Angeles" }).format(new Date(iso));
}

/** Turns a real voice-agent call (call_leads row) into a Lead-stage file. */
export function callLeadToLoan(row: CallLeadRow): Loan {
  const name = row.name?.trim() || row.phone || "Unknown caller";
  return {
    id: `call-${row.id}`,
    source: "call_leads",
    name,
    state: "—",
    purpose: "Voice agent lead",
    amount: "not captured",
    program: "TBD",
    stage: 0,
    health: row.recap_sent_at ? "ok" : "attention",
    owner: "Processor 1",
    waiting: row.recap_sent_at ? "Borrower to start the application from the recap" : "Recap email not sent yet",
    bot: "Concierge",
    botNow: row.recap_sent_at ? `Recap emailed ${shortTime(row.recap_sent_at)}` : "Call saved; no recap sent",
    lastContact: `Voice agent call · ${shortTime(row.created_at)}`,
    lock: "Not quoted",
    closing: "",
    vesta: "not yet",
    trid: "No application yet",
    tridState: "muted",
    // Consent capture is not stored on call_leads yet; shown as missing until it is.
    consent: { aiDisclosure: true, tcpa: false, esign: false, recording: true },
    dates: [shortDate(row.created_at)],
    gaps: row.recap_sent_at ? [] : [0],
    conditions: [],
    callSummary: row.summary,
    phone: row.phone,
    email: row.email,
  };
}

export type LoadedLoans = {
  loans: Loan[];
  liveCount: number;
  liveError: string | null;
  vesta: VestaPipelineResult;
};

const LEAD_COLUMNS = "id, call_id, phone, email, name, transcript, summary, recap_sent_at, created_at";

/** Voice-agent leads, newest first, without the ones a person archived or deleted. */
async function loadCallLeads(): Promise<{ loans: Loan[]; error: string | null }> {
  if (!supabaseConfigured()) return { loans: [], error: null };
  try {
    const [{ data, error }, hidden] = await Promise.all([
      getSupabaseAdmin().from("call_leads").select(LEAD_COLUMNS).order("created_at", { ascending: false }).limit(300),
      loadHidden("lead"),
    ]);
    if (error) throw error;
    const rows = ((data ?? []) as CallLeadRow[]).filter((r) => !hidden.rows.has(r.id)).slice(0, 100);
    return { loans: rows.map(callLeadToLoan), error: null };
  } catch (err) {
    return { loans: [], error: err instanceof Error ? err.message : "Unknown error" };
  }
}

export type ManagedLead = { row: CallLeadRow; archivedBy?: string; archivedAt?: string };

/** For the Leads page: active leads, and archived ones with who archived them. Deleted ones are never listed. */
export async function loadLeadsForManager(): Promise<{ active: ManagedLead[]; archived: ManagedLead[]; hidden: HiddenItems; error: string | null }> {
  const hidden = await loadHidden("lead");
  if (!supabaseConfigured()) return { active: [], archived: [], hidden, error: "Supabase isn't set up for the admin app." };
  const db = getSupabaseAdmin();
  const archivedIds = Array.from(hidden.rows.values()).filter((r) => r.state === "archived").map((r) => r.item_id).slice(0, 500);
  const [recent, arch] = await Promise.all([
    db.from("call_leads").select(LEAD_COLUMNS).order("created_at", { ascending: false }).limit(500),
    archivedIds.length ? db.from("call_leads").select(LEAD_COLUMNS).in("id", archivedIds) : Promise.resolve({ data: [], error: null }),
  ]);
  const error = recent.error?.message ?? arch.error?.message ?? null;
  const active = ((recent.data ?? []) as CallLeadRow[]).filter((r) => !hidden.rows.has(r.id)).map((row) => ({ row }));
  const archived = ((arch.data ?? []) as CallLeadRow[])
    .map((row) => ({ row, archivedBy: hidden.rows.get(row.id)?.updated_by, archivedAt: hidden.rows.get(row.id)?.updated_at }))
    .sort((a, b) => (b.archivedAt ?? "").localeCompare(a.archivedAt ?? ""));
  return { active, archived, hidden, error };
}

/** Real voice-agent leads (newest first), then real loan files from the Vesta pipeline view. */
// Pages read the copy the 30-minute pipeline sync saved (lib/vesta/sync.ts), so a page view
// makes no Vesta call. Only without a fresh copy of the view in use do they read Vesta, and
// then they also refresh the HLA loan list (at most every 10 minutes per server).
// cache(): the layout and the page both load loans; this makes it one load per request.
let lastSaved = 0;
function rememberHlaLoans(env: VestaEnv, loans: Loan[]) {
  if (Date.now() - lastSaved < 10 * 60_000) return;
  lastSaved = Date.now();
  try {
    after(async () => {
      const r = await saveHlaLoans(env, loans);
      if (!r.ok) console.warn(`HLA loan list not saved: ${r.error}`);
    });
  } catch {
    // Outside a request (no after()): skip; the scheduled sync covers it.
  }
}

export const loadLoans = cache(async (): Promise<LoadedLoans> => {
  const env = await currentVestaEnv();
  const pipeline = async (): Promise<VestaPipelineResult> => {
    const synced = await loadSyncedPipeline(env);
    if (synced) return synced;
    const live = await loadVestaPipelineFor(env);
    if (!live.error && live.loans.length) rememberHlaLoans(live.env, live.loans);
    return live;
  };
  const [leads, vesta] = await Promise.all([loadCallLeads(), pipeline()]);
  return { loans: [...leads.loans, ...vesta.loans], liveCount: leads.loans.length, liveError: leads.error, vesta };
});

export async function loadLoan(id: string): Promise<Loan | null> {
  const { loans } = await loadLoans();
  return loans.find((l) => l.id === id) ?? null;
}
