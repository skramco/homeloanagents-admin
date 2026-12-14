/**
 * Vesta pricing (Optimal Blue behind it) for the welcome sequence.
 *
 * From Vesta's own spec (GET {api}/swagger, v26.4):
 *   POST /loans/{id}/pricing/quote-scenarios       { queryType, rateLockDuration, optimalBlueGetQuotesRequest? } -> job id
 *   GET  /loans/{id}/pricing/quote-scenarios/{job}  -> { jobStatus, errors, details: PricingQuoteScenario[] }
 *   POST /loans/{id}/pricing/select-quote          { quoteId } -> job id (applies the program to the loan)
 *   POST /loans/{id}/fees                          { township, subAgentId, subAgentOfficeId, endorsementIds } -> job id
 *   GET  /loans/{id}/fees/options/{townships|sub-agents|endorsements}
 *
 * Fetching quotes doesn't change the loan's product. Selecting a quote and pulling fees do, so
 * those run only when a person clicks Apply (Mark, since it sets the rate), as the bot's Vesta user.
 *
 * Optimal Blue refuses to price without: borrower citizenship (on the loan), mortgage type,
 * a credit score, the LO compensation payer and a DTI above 0 (BETA, Dec 14 2026). The
 * borrower's answers fill the score and DTI as request overrides, so the loan isn't changed
 * just to get a quote.
 */

import { vestaFetch, type VestaEnv } from "./vesta/config";
import { isSpecialProgram } from "./welcome-fields";

export { isSpecialProgram };

export type Quote = {
  quoteId: string;
  programName: string;
  investorName: string | null;
  rate: number;
  /** Points: positive is a cost to the borrower, negative a credit. 0 is par. */
  points: number;
  apr: number | null;
  payment: number;
  termMonths: number;
  lockDays: number | null;
  mortgageType: string | null;
  eligible: boolean;
};

export type QuoteRun = {
  at: string;
  jobId: string | null;
  error: string | null;
  total: number;
  eligible: number;
  best: Quote | null;
  /** Next best near-par options, for the reviewer. */
  others: Quote[];
  /** What Optimal Blue said most often when nothing was eligible. */
  reasons: string[];
  tolerance: number;
};

/** How far from par still counts as "near par", in points. PRICING_PAR_TOLERANCE, default 0.5. */
export const parTolerance = () => {
  const v = Number(process.env.PRICING_PAR_TOLERANCE);
  return Number.isFinite(v) && v > 0 && v <= 3 ? v : 0.5;
};


type Json = Record<string, unknown>;
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function toQuote(x: Json): Quote | null {
  const rate = num(x.pricingEngineNoteRate);
  const points = num(x.pricingEnginePoints);
  const payment = num(x.monthlyPayment);
  if (rate === null || points === null || payment === null || typeof x.quoteId !== "string") return null;
  return {
    quoteId: x.quoteId,
    programName: typeof x.programName === "string" ? x.programName : "Program",
    investorName: typeof x.investorName === "string" ? x.investorName : null,
    rate,
    points,
    apr: num(x.annualPercentageRate),
    payment,
    termMonths: num(x.loanTermMonthsCount) ?? 360,
    lockDays: num(x.rateLockPeriod),
    mortgageType: typeof x.mortgageType === "string" ? x.mortgageType : null,
    eligible: x.eligible === true || x.eligibilityStatus === "Eligible",
  };
}

/**
 * The best program: among eligible quotes within `tolerance` points of par, the lowest monthly
 * payment, then the smaller cost. Programs with eligibility the bot can't check (HomeReady and
 * Home Possible income limits, profession programs) are never picked as best while a standard
 * program qualifies; they're listed first among the others when their payment is lower.
 */
export function pickBest(quotes: Quote[], tolerance = parTolerance()): { best: Quote | null; others: Quote[] } {
  const near = quotes.filter((q) => q.eligible && Math.abs(q.points) <= tolerance);
  const sorted = [...near].sort((a, b) => a.payment - b.payment || a.points - b.points || a.rate - b.rate);
  const best = sorted.find((q) => !isSpecialProgram(q.programName)) ?? sorted[0] ?? null;
  // One line per program and term, its best near-par row.
  const seen = new Set<string>([best ? `${best.programName}|${best.termMonths}` : ""]);
  const others: Quote[] = [];
  for (const q of sorted) {
    if (q === best) continue;
    const k = `${q.programName}|${q.termMonths}`;
    if (seen.has(k)) continue;
    seen.add(k);
    others.push(q);
    if (others.length >= 4) break;
  }
  return { best, others };
}


export function summarize(at: string, jobId: string | null, details: unknown, errors: string[], tolerance = parTolerance()): QuoteRun {
  const rows = Array.isArray(details) ? (details as Json[]) : [];
  const quotes = rows.map(toQuote).filter((q): q is Quote => q !== null);
  const { best, others } = pickBest(quotes, tolerance);
  const counts = new Map<string, number>();
  if (!best) for (const r of rows) for (const why of Array.isArray(r.ineligibleReasons) ? (r.ineligibleReasons as string[]) : []) counts.set(why, (counts.get(why) ?? 0) + 1);
  const reasons = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([w]) => w);
  return { at, jobId, error: errors.length ? errors.join("; ") : null, total: rows.length, eligible: quotes.filter((q) => q.eligible).length, best, others, reasons, tolerance };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Polls a Vesta job until it finishes or the time runs out. */
export async function waitForJob(path: string, env: VestaEnv, headers: Record<string, string> = {}, budgetMs = 40_000): Promise<{ status: string; details: unknown; errors: string[] }> {
  const began = Date.now();
  let wait = 1500;
  for (;;) {
    const res = await vestaFetch(path, { headers, signal: AbortSignal.timeout(15_000) }, env);
    if (!res.ok) return { status: "Failed", details: null, errors: [`Vesta answered ${res.status}: ${(await res.text()).slice(0, 200)}`] };
    const body = (await res.json()) as { jobStatus?: string; details?: unknown; errors?: string[] };
    const status = body.jobStatus ?? "Unknown";
    if (status !== "NotStarted" && status !== "InProgress") return { status, details: body.details ?? null, errors: body.errors ?? [] };
    if (Date.now() - began > budgetMs) return { status: "TimedOut", details: null, errors: ["Vesta was still working after 40 seconds. Try again in a minute."] };
    await sleep(wait);
    wait = Math.min(wait * 1.5, 5000);
  }
}

/** What the borrower told us, as Optimal Blue request overrides. */
export type PricingInputs = { creditScore?: number | null; dti?: number | null; occupancy?: string | null };

export function quoteRequest(inputs: PricingInputs, lockDays = 30): Json {
  const ob: Json = { compensationPaidByType: process.env.PRICING_COMP_PAID_BY || "Lender" };
  if (inputs.creditScore) ob.lowestMedianCreditScore = Math.round(inputs.creditScore);
  if (inputs.dti) ob.debtToIncomeRatio = Math.round(inputs.dti * 100) / 100;
  if (inputs.occupancy) ob.intendedUsageType = inputs.occupancy;
  return { queryType: "InitialQuery", rateLockDuration: lockDays, optimalBlueGetQuotesRequest: ob };
}

/** Asks Vesta for quotes and waits for them. Doesn't change the loan. */
export async function fetchQuotes(env: VestaEnv, vestaId: string, inputs: PricingInputs, userId?: string | null): Promise<QuoteRun> {
  const at = new Date().toISOString();
  const id = encodeURIComponent(vestaId);
  const headers: Record<string, string> = userId ? { "x-userId": userId } : {};
  try {
    const res = await vestaFetch(`/loans/${id}/pricing/quote-scenarios`, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(quoteRequest(inputs)), signal: AbortSignal.timeout(15_000) }, env);
    const text = await res.text();
    if (!res.ok) return summarize(at, null, null, [`Vesta answered ${res.status}: ${text.slice(0, 200)}`]);
    const jobId = JSON.parse(text) as string;
    const job = await waitForJob(`/loans/${id}/pricing/quote-scenarios/${encodeURIComponent(jobId)}`, env, headers);
    return summarize(at, jobId, job.details, job.status === "Completed" ? [] : job.errors.length ? job.errors : [`Pricing ${job.status}`]);
  } catch (e) {
    return summarize(at, null, null, [e instanceof Error ? e.message : String(e)]);
  }
}
