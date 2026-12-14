"use server";

import { CITIZENSHIP, CREDIT, OCCUPANCY, readToken, saveWelcome, type Answers } from "@/lib/welcome-state";

export type FinishResult = { ok: true } | { ok: false; error: string };

const money = (v: FormDataEntryValue | null) => {
  const n = Number(String(v ?? "").replace(/[$,\s]/g, ""));
  return Number.isFinite(n) && n >= 0 && n < 10_000_000 ? Math.round(n) : null;
};

/** The borrower's answers from the details page. Saved only; a person moves them into Vesta. */
export async function saveDetails(token: string, form: FormData): Promise<FinishResult> {
  const who = readToken(token);
  if (!who) return { ok: false, error: "This link has expired. Reply to our email and we'll send a new one." };
  const a: Answers = {};
  const cit = String(form.get("citizenship") ?? "");
  if (cit) {
    if (!CITIZENSHIP.some(([v]) => v === cit)) return { ok: false, error: "Pick your citizenship." };
    a.citizenship = cit;
  }
  const occ = String(form.get("occupancy") ?? "");
  if (occ) {
    if (!OCCUPANCY.some(([v]) => v === occ)) return { ok: false, error: "Pick how you'll use the home." };
    a.occupancy = occ;
  }
  const score = Number(form.get("creditScore") ?? "");
  if (form.get("creditScore")) {
    if (!CREDIT.some(([v]) => v === score)) return { ok: false, error: "Pick a credit score range." };
    a.creditScore = score;
  }
  if (form.has("monthlyIncome")) {
    const n = money(form.get("monthlyIncome"));
    if (!n) return { ok: false, error: "Enter your monthly income before taxes." };
    a.monthlyIncome = n;
  }
  if (form.has("monthlyDebts")) {
    const n = money(form.get("monthlyDebts"));
    if (n === null) return { ok: false, error: "Enter your monthly debt payments (0 if none)." };
    a.monthlyDebts = n;
  }
  const mil = String(form.get("military") ?? "");
  if (mil) a.military = mil === "yes";
  const phone = String(form.get("phone") ?? "").replace(/[^\d+]/g, "");
  if (phone) {
    if (phone.replace(/\D/g, "").length < 10) return { ok: false, error: "Enter a 10-digit phone number." };
    a.phone = phone;
  }
  const err = await saveWelcome(who.env, who.vestaId, { answers: a, answeredAt: new Date().toISOString() }, "borrower");
  return err ? { ok: false, error: "We couldn't save that. Please try again, or reply to our email." } : { ok: true };
}
