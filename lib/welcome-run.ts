/**
 * The Welcome page's work: what each new application needs next, and the Vesta steps a person
 * starts from there (save the borrower's answers, run pricing, apply the program and pull fees).
 *
 * Writes go through vestaAsBot, as the bot's Vesta user, so they're logged like every bot call
 * and the guard rails apply. A person's click on the Welcome page is the OK.
 */

import { getSupabaseAdmin } from "./supabase/admin";
import { supabaseConfigured } from "./reviews";
import type { Loan } from "./types";
import type { VestaEnv } from "./vesta/config";
import { getJson } from "./vesta/loan";
import { vestaAsBot, vestaUserFor } from "./tasks/bot-vesta";
import { loadBotSettings } from "./tasks/store";
import { draftsForContexts, contextsFor, type Json } from "./drafts";
import { saveDrafts, loadStoredDrafts } from "./draft-store";
import { fetchQuotes, waitForJob, type Quote } from "./pricing";
import { HLA_LEAD_SOURCE, pricingLeadSource, estimateDti, fromVesta, loadWelcome, unitsToFill, missingFields, saveWelcome, type Applied, type Answers, type WelcomeState } from "./welcome-state";
import { detailsDraftId, summaryDraftId, welcomeDraftId } from "./welcome";

const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

export const PRICING_BOT = "lock_and_pricing";
export const INTAKE_BOT = "intake_setup";

export type SentState = { status: "none" | "waiting" | "approved" | "sent" | "rejected" | "failed"; at: string | null; error: string | null };

/** What happened to the sequence's emails for these loans, by draft id. */
export async function sentStates(loanRefs: string[]): Promise<Map<string, SentState>> {
  const out = new Map<string, SentState>();
  if (!supabaseConfigured() || !loanRefs.length) return out;
  const r = await getSupabaseAdmin()
    .from("outbound_messages")
    .select("id, outcome, send_status, send_error, sent_at, reviewed_at")
    .in("loan_ref", loanRefs)
    .in("task_type", ["Welcome", "Details request", "Pricing summary"]);
  for (const row of (r.data ?? []) as { id: string; outcome: string; send_status: string; send_error: string | null; sent_at: string | null; reviewed_at: string }[]) {
    const status = row.outcome === "rejected" ? "rejected" : row.send_status === "sent" ? "sent" : row.send_status === "failed" ? "failed" : "approved";
    out.set(row.id, { status, at: row.sent_at ?? row.reviewed_at, error: row.send_error });
  }
  return out;
}

export type WelcomeRow = {
  loan: Loan;
  vestaId: string;
  borrower: string;
  amount: number | null;
  answers: Answers;
  fromVesta: Answers;
  missing: string[];
  dti: number | null;
  state: WelcomeState;
  emails: { welcome: SentState; details: SentState; summary: SentState | null };
  needsCitizenshipSave: boolean;
};

export function rowFor(loan: Loan, vLoan: Json, state: WelcomeState, sent: Map<string, SentState>): WelcomeRow {
  const vestaId = loan.id.replace(/^v-/, "").toLowerCase();
  const answers = state.answers ?? {};
  const v = fromVesta(vLoan);
  const none: SentState = { status: "waiting", at: null, error: null };
  const summaryId = state.applied?.ok ? summaryDraftId(vestaId, state.applied.quote.quoteId) : null;
  return {
    loan,
    vestaId,
    borrower: typeof vLoan.primaryBorrowerFullName === "string" ? vLoan.primaryBorrowerFullName : loan.name,
    amount: num(vLoan.loanAmount),
    answers,
    fromVesta: v,
    missing: missingFields(vLoan, answers),
    dti: estimateDti(vLoan, answers),
    state,
    emails: {
      welcome: sent.get(welcomeDraftId(vestaId)) ?? none,
      details: sent.get(detailsDraftId(vestaId)) ?? (missingFields(vLoan).length ? none : { status: "none", at: null, error: null }),
      summary: summaryId ? sent.get(summaryId) ?? none : null,
    },
    needsCitizenshipSave: !v.citizenship && Boolean(answers.citizenship),
  };
}

/** The loan as Vesta has it now (one call). */
export async function liveLoan(env: VestaEnv, vestaId: string): Promise<Json> {
  const v = await getJson(`/loans/${encodeURIComponent(vestaId)}`, env);
  if (!isObj(v)) throw new Error("Vesta returned no loan.");
  return v;
}

async function bot(id: string) {
  const b = (await loadBotSettings()).get(id);
  return b;
}

/** Writes what pricing needs onto the Vesta loan: the borrower's citizenship and occupancy, and 1 unit for a one-unit home when Vesta has none. */
export async function saveAnswersToVesta(env: VestaEnv, vestaId: string, person: string): Promise<{ ok: boolean; message: string }> {
  const [vLoan, states, b] = await Promise.all([liveLoan(env, vestaId), loadWelcome(env, [vestaId]), bot(INTAKE_BOT)]);
  const a = states.get(vestaId.toLowerCase())?.answers ?? {};
  const have = fromVesta(vLoan);
  const borrower = Array.isArray(vLoan.borrowers) ? (vLoan.borrowers as Json[])[0] : undefined;
  if (!b) return { ok: false, message: "The Intake bot isn't set up yet (Settings, Bots)." };
  const loanRef = `v-${vestaId}`;
  const calls: { method: "PATCH"; path: string; body: Json; what: string }[] = [];
  if (a.citizenship && !have.citizenship && typeof borrower?.id === "string")
    calls.push({ method: "PATCH", path: `/loans/${encodeURIComponent(vestaId)}/borrowers/${encodeURIComponent(borrower.id)}`, body: { citizenshipType: a.citizenship }, what: "citizenship" });
  const units = unitsToFill(vLoan);
  const property: Json = {
    ...(a.occupancy && !have.occupancy ? { intendedUsageType: a.occupancy } : {}),
    ...(units ? { numberOfUnits: units } : {}),
  };
  if (Object.keys(property).length)
    calls.push({ method: "PATCH", path: `/loans/${encodeURIComponent(vestaId)}/subject-property`, body: property, what: [property.intendedUsageType ? "occupancy" : "", units ? "number of units" : ""].filter(Boolean).join(" and ") });
  if (!calls.length) return { ok: true, message: "Vesta already has these answers." };
  const done: string[] = [];
  for (const c of calls) {
    const r = await vestaAsBot({ bot: b, loanRef, templateId: "SU-07", method: c.method, path: c.path, body: c.body, env });
    if (!r.ok) {
      await saveWelcome(env, vestaId, { savedToVesta: { by: person, at: new Date().toISOString(), ok: false, error: `${c.what}: ${r.error}` } }, person);
      return { ok: false, message: `Couldn't save ${c.what}: ${r.error}` };
    }
    done.push(c.what);
  }
  await saveWelcome(env, vestaId, { savedToVesta: { by: person, at: new Date().toISOString(), ok: true, error: null } }, person);
  return { ok: true, message: `Saved ${done.join(" and ")} to Vesta.` };
}

/**
 * Pricing in Vesta can clear or change loanProduct.pricingLeadSource. Puts it back and checks it stuck.
 * Returns null when it's right, or a message for the person when it couldn't be fixed.
 */
export async function keepLeadSource(env: VestaEnv, vestaId: string, want: string, write: (body: Json) => Promise<{ ok: boolean; error?: string }>): Promise<string | null> {
  const now = pricingLeadSource(await liveLoan(env, vestaId).catch(() => ({}) as Json));
  if (now === want) return null;
  const w = await write({ loanProduct: { pricingLeadSource: want } });
  if (!w.ok) return `Vesta changed the pricing lead source to ${now ?? "blank"} and putting back "${want}" failed: ${w.error}. Set it in Vesta or the loan drops off the pipeline.`;
  const again = pricingLeadSource(await liveLoan(env, vestaId).catch(() => ({}) as Json));
  return again === want ? null : `The pricing lead source is ${again ?? "blank"}, not "${want}". Set it in Vesta or the loan drops off the pipeline.`;
}

/** Runs pricing with the borrower's answers. Reads only: the loan's product doesn't change. */
export async function runPricing(env: VestaEnv, vestaId: string, person: string): Promise<{ ok: boolean; message: string }> {
  const [vLoan, states, b] = await Promise.all([liveLoan(env, vestaId), loadWelcome(env, [vestaId]), bot(PRICING_BOT)]);
  const a = states.get(vestaId.toLowerCase())?.answers ?? {};
  const v = fromVesta(vLoan);
  if (!v.citizenship) return { ok: false, message: a.citizenship ? "Save the borrower's answers to Vesta first: pricing needs citizenship on the loan." : "Pricing needs the borrower's citizenship. Send the details email first." };
  if (unitsToFill(vLoan)) return { ok: false, message: "Click Save answers to Vesta first: pricing needs the number of units on the loan." };
  const prop = (vLoan.subjectProperty ?? {}) as Json;
  if (!((prop.numberOfUnits as number) > 0)) return { ok: false, message: "Pricing needs the number of units on the loan. Set it in Vesta (Subject property)." };
  const creditScore = v.creditScore ?? a.creditScore ?? null;
  const dti = estimateDti(vLoan, a);
  if (!creditScore) return { ok: false, message: "Pricing needs a credit score (or the borrower's estimate)." };
  if (!dti) return { ok: false, message: "Pricing needs the borrower's income to estimate DTI." };
  const run = await fetchQuotes(env, vestaId, { creditScore, dti, occupancy: v.occupancy ?? a.occupancy ?? null }, vestaUserFor(b, env)?.id ?? null);
  const lead = b ? await keepLeadSource(env, vestaId, pricingLeadSource(vLoan) ?? HLA_LEAD_SOURCE(), (body) => vestaAsBot({ bot: b, loanRef: `v-${vestaId}`, templateId: "SU-09", method: "PATCH", path: `/loans/${encodeURIComponent(vestaId)}`, body, env })) : null;
  if (lead) return { ok: false, message: lead };
  const err = await saveWelcome(env, vestaId, { quotes: { ...run, by: person } }, person);
  if (run.error) return { ok: false, message: `Pricing failed: ${run.error}` };
  if (!run.best) return { ok: false, message: `No eligible program near par.${run.reasons.length ? ` Most common reason: ${run.reasons[0]}.` : ""}` };
  return { ok: !err, message: err ? `Priced, but couldn't save: ${err}` : `Best near par: ${run.best.programName} at ${run.best.rate}%.` };
}

/** Selects the quote in Vesta, then pulls closing costs. Mark only (it sets the rate on the loan). */
export async function applyQuote(env: VestaEnv, loan: Loan, quoteId: string, person: string): Promise<{ ok: boolean; message: string }> {
  const vestaId = loan.id.replace(/^v-/, "").toLowerCase();
  const state = (await loadWelcome(env, [vestaId])).get(vestaId) ?? {};
  const run = state.quotes;
  const quote: Quote | undefined = [run?.best, ...(run?.others ?? [])].find((q) => q?.quoteId === quoteId) ?? undefined;
  if (!run || !quote) return { ok: false, message: "That quote isn't from the latest pricing run. Run pricing again." };
  if (Date.now() - new Date(run.at).getTime() > 4 * 3600_000) return { ok: false, message: "This pricing is more than 4 hours old. Run pricing again first." };
  const [pricingBot, disclosureBot] = await Promise.all([bot(PRICING_BOT), bot("disclosure")]);
  if (!pricingBot) return { ok: false, message: "The Lock & Pricing bot isn't set up yet (Settings, Bots)." };
  const id = encodeURIComponent(vestaId);
  const fail = async (error: string) => {
    const applied: Applied = { by: person, at: new Date().toISOString(), quote, ok: false, error, fees: null };
    await saveWelcome(env, vestaId, { applied }, person);
    return { ok: false, message: error };
  };

  // Selecting a quote can wipe the pricing lead source, and the HLA pipeline view filters on it.
  const keepSource = pricingLeadSource(await liveLoan(env, vestaId).catch(() => ({}) as Json)) ?? HLA_LEAD_SOURCE();
  const putBack = (body: Json) => vestaAsBot({ bot: pricingBot, loanRef: loan.id, templateId: "SU-09", method: "PATCH", path: `/loans/${id}`, body, env });

  // 1. Select the quote (applies program, rate and price to the loan).
  const sel = await vestaAsBot({ bot: pricingBot, loanRef: loan.id, templateId: "SU-09", method: "POST", path: `/loans/${id}/pricing/select-quote`, body: { quoteId }, env });
  if (!sel.ok) return fail(`Selecting the program failed: ${sel.error}`);
  const user = vestaUserFor(pricingBot, env)!;
  const selJob = await waitForJob(`/loans/${id}/pricing/select-quote/${encodeURIComponent(String(sel.data))}`, env, { "x-userId": user.id });
  if (selJob.status !== "Completed") {
    const lead = await keepLeadSource(env, vestaId, keepSource, putBack);
    return fail(`Selecting the program ${selJob.status}: ${selJob.errors.join("; ") || "no detail"}${lead ? ` ${lead}` : ""}`);
  }
  // Put it back right away, before anything else reads the loan.
  await keepLeadSource(env, vestaId, keepSource, putBack);

  // 2. Pull closing costs (title, recording, transfer taxes) with Vesta's suggested options.
  const feeBot = disclosureBot ?? pricingBot;
  const feeUser = vestaUserFor(feeBot, env);
  let feesError: string | null = null;
  try {
    const [towns, agents, ends] = await Promise.all([
      getJson(`/loans/${id}/fees/options/townships`, env).catch(() => null),
      getJson(`/loans/${id}/fees/options/sub-agents`, env).catch(() => null),
      getJson(`/loans/${id}/fees/options/endorsements`, env).catch(() => null),
    ]);
    const agent = Array.isArray(agents) ? (agents[0] as Json | undefined) : undefined;
    const body: Json = {
      ...(isObj(towns) && typeof towns.suggestedTownship === "string" ? { township: towns.suggestedTownship } : {}),
      ...(agent ? { subAgentId: agent.subAgentId, subAgentOfficeId: agent.subAgentOfficeId } : {}),
      ...(Array.isArray(ends) ? { endorsementIds: (ends as Json[]).filter((e) => e.default === true).map((e) => e.endorsementId) } : {}),
    };
    const pull = await vestaAsBot({ bot: feeBot, loanRef: loan.id, templateId: "DS-01", method: "POST", path: `/loans/${id}/fees`, body, env });
    if (!pull.ok) feesError = `Pulling fees failed: ${pull.error}`;
    else {
      const job = await waitForJob(`/loans/${id}/fees/${encodeURIComponent(String(pull.data))}`, env, feeUser ? { "x-userId": feeUser.id } : {});
      if (job.status !== "Completed") feesError = `Pulling fees ${job.status}: ${job.errors.join("; ") || "no detail"}`;
    }
  } catch (e) {
    feesError = `Pulling fees failed: ${e instanceof Error ? e.message : String(e)}`;
  }

  // Fees run after the select; check the lead source once more.
  const leadProblem = await keepLeadSource(env, vestaId, keepSource, putBack);

  // 3. Read the totals back.
  const [after, costs] = await Promise.all([liveLoan(env, vestaId).catch(() => ({}) as Json), getJson(`/loans/${id}/closing-costs`, env).catch(() => [])]);
  const lines = (Array.isArray(costs) ? (costs as Json[]) : [])
    .map((c) => ({ name: String(c.description ?? c.feeType ?? "Fee"), amount: num(c.totalBorrowerPaidAmount) ?? num(c.calculatedTotalFeeAmount) ?? 0 }))
    .filter((l) => l.amount > 0)
    .sort((a, b) => b.amount - a.amount);
  const applied: Applied = {
    by: person,
    at: new Date().toISOString(),
    quote,
    ok: true,
    error: feesError,
    fees: { total: num(after.totalClosingCosts), borrowerPaid: num(after.totalBorrowerPaidClosingCosts), cashToClose: num(after.requiredCashToClose), lines: lines.slice(0, 25) },
  };
  const err = await saveWelcome(env, vestaId, { applied }, person);
  await redraft(env, loan).catch(() => undefined);
  if (leadProblem) return { ok: false, message: `Program applied, but: ${leadProblem}` };
  if (err) return { ok: true, message: `Applied in Vesta, but couldn't save here: ${err}` };
  return { ok: true, message: feesError ? `Program applied. ${feesError}` : "Program applied and closing costs pulled. The summary email is in the Inbox for your OK." };
}

/** Rebuilds today's drafts for one loan, so a new step's email shows in the Inbox now. */
export async function redraft(env: VestaEnv, loan: Loan): Promise<void> {
  const stored = await loadStoredDrafts(env, [loan.id]);
  if (!stored.available) return;
  const { contexts } = await contextsFor([loan], env);
  if (!contexts.length) return;
  await saveDrafts(env, [loan.id], await draftsForContexts(contexts, env));
}

