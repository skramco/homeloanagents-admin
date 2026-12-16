"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { SESSION_COOKIE, verifySessionValue } from "@/lib/session";
import { currentVestaEnv } from "@/lib/vesta/config";
import { loadLoan } from "@/lib/data";
import { applyQuote, runPricing, saveAnswersToVesta } from "@/lib/welcome-run";

export type WelcomeResult = { ok: boolean; message: string };

async function who(): Promise<string | null> {
  return (await verifySessionValue((await cookies()).get(SESSION_COOKIE)?.value))?.name ?? null;
}

const vestaIdOf = (loanRef: string) => (/^v-[0-9a-f-]{36}$/i.test(loanRef) ? loanRef.slice(2).toLowerCase() : null);

async function guard<T extends WelcomeResult>(loanRef: string, fn: (person: string, vestaId: string) => Promise<T>): Promise<WelcomeResult> {
  const person = await who();
  if (!person) return { ok: false, message: "Your session ended. Sign in again." };
  const id = vestaIdOf(loanRef);
  if (!id) return { ok: false, message: "Not a Vesta loan." };
  try {
    const r = await fn(person, id);
    revalidatePath("/loans", "layout");
    return r;
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}

/** Moves the borrower's citizenship and occupancy answers into Vesta (the click is the OK). */
export async function saveAnswersAction(loanRef: string): Promise<WelcomeResult> {
  return guard(loanRef, async (person, id) => saveAnswersToVesta(await currentVestaEnv(), id, person));
}

/** Gets quotes from Vesta. Reads only. */
export async function runPricingAction(loanRef: string): Promise<WelcomeResult> {
  return guard(loanRef, async (person, id) => runPricing(await currentVestaEnv(), id, person));
}

/** Applies a quote to the loan and pulls closing costs. Mark only: it sets the rate on the loan. */
export async function applyQuoteAction(loanRef: string, quoteId: string): Promise<WelcomeResult> {
  return guard(loanRef, async (person) => {
    if (person !== "Mark") return { ok: false, message: "Only Mark can apply a rate and price to a loan." };
    const loan = await loadLoan(loanRef);
    if (!loan) return { ok: false, message: "Loan not found in the pipeline." };
    return applyQuote(await currentVestaEnv(), loan, quoteId, person);
  });
}
