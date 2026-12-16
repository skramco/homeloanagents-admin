/**
 * Where each new application is in the welcome sequence, and what the borrower told us.
 *
 * Kept in task_settings under "welcome:<env>:<vestaId>" (one row per loan), so it needs no new
 * migration. The borrower's answers come from the public details page (app/finish); pricing
 * runs and the applied program are recorded here by the Welcome page's actions.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { getSupabaseAdmin } from "./supabase/admin";
import { supabaseConfigured } from "./reviews";
import type { VestaEnv } from "./vesta/config";
import type { Quote, QuoteRun } from "./pricing";

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

export * from "./welcome-fields";
import { type Answers, type FieldId } from "./welcome-fields";

const borrowerOf = (vLoan: Json): Json | undefined => (Array.isArray(vLoan.borrowers) ? (vLoan.borrowers as Json[])[0] : undefined);

/** What the loan already has in Vesta, field by field. */
export function fromVesta(vLoan: Json): Answers {
  const b = borrowerOf(vLoan);
  const prop = isObj(vLoan.subjectProperty) ? vLoan.subjectProperty : {};
  const phones = Array.isArray(b?.phoneNumbers) ? (b!.phoneNumbers as Json[]).map((p) => str(p.number)).filter(Boolean) : [];
  const score = num(vLoan.lowestMedianCreditScore) ?? num(isObj(b?.medianCreditScore) ? (b!.medianCreditScore as Json).score : null);
  const income = num(vLoan.totalMonthlyIncome);
  return {
    citizenship: str(b?.citizenshipType) ?? undefined,
    occupancy: str(prop.intendedUsageType) ?? undefined,
    creditScore: score ?? undefined,
    monthlyIncome: income && income > 0 ? income : undefined,
    monthlyDebts: num(vLoan.totalMonthlyObligation) && income ? (num(vLoan.totalMonthlyObligation) as number) : undefined,
    phone: (phones[0] as string | undefined) ?? undefined,
  };
}

/** Vesta property types that are always one unit. */
const ONE_UNIT_TYPES = new Set(["SingleFamily", "Condominium", "Cooperative", "ManufacturedHome", "PlannedUnitDevelopment", "Condotel"]);

/**
 * The unit count to write onto the loan when Vesta has none: 1 for a one-unit property type.
 * Optimal Blue rejects pricing without it ("Value cannot be null. (Parameter 'req.NumberOfUnits')"),
 * and loans from the apply portal leave it blank. Two-to-four unit and multifamily stay for a person.
 */
export function unitsToFill(vLoan: Json): number | null {
  const prop = isObj(vLoan.subjectProperty) ? vLoan.subjectProperty : {};
  if ((num(prop.numberOfUnits) ?? 0) > 0) return null;
  const type = str(prop.propertyType);
  return type && ONE_UNIT_TYPES.has(type) ? 1 : null;
}

/** Fields still needed to price: missing from Vesta and not answered yet. */
export function missingFields(vLoan: Json, answers: Answers = {}): FieldId[] {
  const have = { ...fromVesta(vLoan), ...answers };
  const product = isObj(vLoan.loanProduct) ? vLoan.loanProduct : {};
  const dtiKnown = (num(vLoan.debtToIncomeRatio) ?? 0) > 0;
  const out: FieldId[] = [];
  if (!have.citizenship) out.push("citizenship");
  if (!have.occupancy) out.push("occupancy");
  if (!have.creditScore) out.push("creditScore");
  if (!dtiKnown && !have.monthlyIncome) out.push("monthlyIncome");
  if (!dtiKnown && have.monthlyDebts === undefined) out.push("monthlyDebts");
  if (!str(product.mortgageType) && have.military === undefined) out.push("military");
  if (!have.phone) out.push("phone");
  return out;
}

/** Fields pricing can't run without (phone is nice to have). */
export const pricingBlockers = (missing: FieldId[]) => missing.filter((f) => f !== "phone");

/**
 * Estimated DTI: (debts + estimated housing payment) / income. Housing is principal and interest
 * at 7% over 30 years plus 1.25% a year of the value for taxes and insurance. An estimate for
 * pricing only; underwriting calculates the real one.
 */
export function estimateDti(vLoan: Json, a: Answers): number | null {
  const known = num(vLoan.debtToIncomeRatio);
  if (known && known > 0) return known;
  const income = a.monthlyIncome ?? fromVesta(vLoan).monthlyIncome;
  if (!income) return null;
  const amount = num(vLoan.loanAmount) ?? 0;
  const value = num(vLoan.salesContractPurchasePrice) ?? num(isObj(vLoan.subjectProperty) ? (vLoan.subjectProperty as Json).estimatedValueAmount : null) ?? amount;
  const r = 0.07 / 12;
  const pi = amount ? (amount * r) / (1 - Math.pow(1 + r, -360)) : 0;
  const housing = pi + (value * 0.0125) / 12;
  return Math.round(((housing + (a.monthlyDebts ?? 0)) / income) * 10000) / 100;
}

// ── state ──

export type Applied = {
  by: string;
  at: string;
  quote: Quote;
  ok: boolean;
  error: string | null;
  /** Closing costs after the fee pull, from the loan. */
  fees: { total: number | null; borrowerPaid: number | null; cashToClose: number | null; lines: { name: string; amount: number }[] } | null;
};

export type WelcomeState = {
  answers?: Answers;
  answeredAt?: string;
  savedToVesta?: { by: string; at: string; ok: boolean; error: string | null };
  quotes?: QuoteRun & { by: string };
  applied?: Applied;
};

const key = (env: VestaEnv, vestaId: string) => `welcome:${env}:${vestaId.toLowerCase()}`;

export async function loadWelcome(env: VestaEnv, vestaIds: string[]): Promise<Map<string, WelcomeState>> {
  const out = new Map<string, WelcomeState>();
  if (!supabaseConfigured() || !vestaIds.length) return out;
  const keys = vestaIds.map((id) => key(env, id));
  for (let i = 0; i < keys.length; i += 100) {
    const r = await getSupabaseAdmin().from("task_settings").select("key, value").in("key", keys.slice(i, i + 100));
    if (r.error) return out;
    for (const row of r.data ?? []) out.set(String(row.key).split(":")[2], (row.value ?? {}) as WelcomeState);
  }
  return out;
}

/** Merges a change into a loan's state. Returns an error, or null. */
export async function saveWelcome(env: VestaEnv, vestaId: string, patch: Partial<WelcomeState>, by: string): Promise<string | null> {
  if (!supabaseConfigured()) return "Supabase isn't set up.";
  const prev = (await loadWelcome(env, [vestaId])).get(vestaId.toLowerCase()) ?? {};
  const r = await getSupabaseAdmin()
    .from("task_settings")
    .upsert({ key: key(env, vestaId), value: { ...prev, ...patch }, updated_by: by, updated_at: new Date().toISOString() });
  return r.error?.message ?? null;
}

// ── the borrower's link ──

const LINK_DAYS = 14;
const b64 = (s: string) => Buffer.from(s).toString("base64url");
const secret = () => process.env.BORROWER_LINK_SECRET || process.env.ADMIN_SESSION_SECRET || "";
const sign = (payload: string) => createHmac("sha256", secret()).update(`finish:${payload}`).digest("base64url").slice(0, 32);

/** A signed link token for one loan, good for 14 days. Null when no secret is set. */
export function detailsToken(env: VestaEnv, vestaId: string, now = Date.now()): string | null {
  if (secret().length < 32) return null;
  const payload = b64(`${env}.${vestaId.toLowerCase()}.${Math.floor(now / 1000) + LINK_DAYS * 86400}`);
  return `${payload}.${sign(payload)}`;
}

export function readToken(token: string, now = Date.now()): { env: VestaEnv; vestaId: string } | null {
  const [payload, sig] = token.split(".");
  if (!payload || !sig || secret().length < 32) return null;
  const want = sign(payload);
  if (want.length !== sig.length || !timingSafeEqual(Buffer.from(want), Buffer.from(sig))) return null;
  const [env, vestaId, exp] = Buffer.from(payload, "base64url").toString().split(".");
  if ((env !== "beta" && env !== "prod") || !vestaId || !(Number(exp) * 1000 > now)) return null;
  return { env, vestaId };
}

/** The borrower-facing link: BORROWER_LINK_BASE (default the admin's own URL) + /finish/<token>. */
export function detailsLink(env: VestaEnv, vestaId: string): string | null {
  const t = detailsToken(env, vestaId);
  const base = (process.env.BORROWER_LINK_BASE || process.env.URL || "https://admin.homeloanagents.com").replace(/\/+$/, "");
  return t ? `${base}/finish/${t}` : null;
}

/** The pricing lead source the HLA pipeline view filters on. A loan without it drops off Mark's pipeline. */
export const HLA_LEAD_SOURCE = () => process.env.PRICING_LEAD_SOURCE?.trim() || "homeloanagents";

export const pricingLeadSource = (vLoan: Record<string, unknown>): string | null => {
  const p = vLoan.loanProduct;
  const v = p && typeof p === "object" ? (p as Record<string, unknown>).pricingLeadSource : null;
  return typeof v === "string" && v.trim() ? v : null;
};
