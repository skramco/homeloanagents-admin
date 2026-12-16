"use server";

import { appGaps, addressBody, parseAddress, parseSsn, ssnBody } from "@/lib/app-gaps";
import { readSecureToken } from "@/lib/secure-link";
import { getJson } from "@/lib/vesta/loan";
import { vestaAsPerson } from "@/lib/vesta/person-write";

export type SecureResult = { ok: true } | { ok: false; error: string };
type Json = Record<string, unknown>;

/**
 * The borrower's answers from the secure page, straight to Vesta. Only items Vesta is still missing
 * are written, so the link can't change what's already on the loan. Nothing is kept in the admin.
 */
export async function saveSecure(token: string, form: FormData): Promise<SecureResult> {
  const who = readSecureToken(token);
  if (!who) return { ok: false, error: "This link has expired. Reply to our email and we'll send a new one." };
  const raw = await getJson(`/loans/${encodeURIComponent(who.vestaId)}`, who.env).catch(() => null);
  if (!raw || typeof raw !== "object") return { ok: false, error: "We couldn't open your application just now. Please try again in a few minutes." };
  const loan = raw as Json;
  const gaps = appGaps(loan);
  if (!gaps.length) return { ok: true };
  const loanRef = `v-${who.vestaId}`;
  const person = "Borrower (secure link)";
  const ssn = gaps.includes("ssn") ? parseSsn(String(form.get("ssn") ?? "")) : null;
  if (ssn && !ssn.ok) return { ok: false, error: ssn.error };
  const addr = gaps.includes("address") ? parseAddress({ line: String(form.get("line") ?? ""), city: String(form.get("city") ?? ""), state: String(form.get("state") ?? ""), zip: String(form.get("zip") ?? "") }) : null;
  if (addr && !addr.ok) return { ok: false, error: addr.error };
  if (ssn?.ok) {
    const b = Array.isArray(loan.borrowers) ? (loan.borrowers[0] as Json | undefined) : undefined;
    const borrowerId = typeof b?.id === "string" ? b.id : null;
    if (!borrowerId) return { ok: false, error: "We couldn't find you on the application. Please call us at (417) 524-3687." };
    const r = await vestaAsPerson({ person, env: who.env, loanRef, method: "PATCH", path: `/loans/${encodeURIComponent(who.vestaId)}/borrowers/${encodeURIComponent(borrowerId)}`, body: ssnBody(ssn), logBody: { taxIdentifier: `•••-••-${ssn.value.slice(-4)}` }, what: "borrower added SSN (secure link)", borrowerLink: true });
    if (!r.ok) return { ok: false, error: "We couldn't save your Social Security number. Check the digits and try again, or call us at (417) 524-3687." };
  }
  if (addr?.ok) {
    const r = await vestaAsPerson({ person, env: who.env, loanRef, method: "PATCH", path: `/loans/${encodeURIComponent(who.vestaId)}/subject-property`, body: addressBody(addr.value), what: "borrower added property address (secure link)", borrowerLink: true });
    if (!r.ok) return { ok: false, error: "We couldn't save the address. Check it and try again, or call us at (417) 524-3687." };
  }
  return { ok: true };
}
