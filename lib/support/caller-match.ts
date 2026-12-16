/**
 * Finds a caller's loan among the HLA loans, for the phone line.
 *
 * Two uses:
 * 1. Live, during the call (app/api/webhooks/voice): the voice agent asks a few questions and the
 *    caller is "verified" only when the answers match one loan. Nothing about the loan is said on
 *    the phone; the status goes by email to the address already on the loan.
 * 2. After the call (pipeline and Inbox): a call whose phone or email is on an existing loan is a
 *    borrower calling about that loan, not a new lead. Staff see it on the loan, with a status
 *    email drafted for review.
 *
 * Pure functions only, so the rules can be tested without Supabase or Vesta.
 */

import { emailKey, phoneKey } from "./keys";

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

/** One HLA loan, reduced to what identifies the borrower. */
export type CallerCandidate = {
  vestaId: string;
  loanNumber: string | null;
  /** First borrower's first name, for the greeting. */
  firstName: string | null;
  /** Every borrower's last name, lower case. */
  lastNames: string[];
  /** Every borrower's email on the loan, lower case. */
  emails: string[];
  /** Every borrower's phone on the loan, last 10 digits. */
  phones: string[];
  /** Subject property ZIP, 5 digits. */
  zip: string | null;
};

const zip5 = (v: unknown) => {
  const d = String(v ?? "").replace(/\D/g, "");
  return d.length >= 5 ? d.slice(0, 5) : null;
};
const last4 = (v: unknown) => {
  const d = String(v ?? "").replace(/\D/g, "");
  return d.length >= 4 ? d.slice(-4) : null;
};
const nameKey = (v: unknown) => (str(v) ?? "").toLowerCase().replace(/[^a-z]/g, "") || null;

/** Builds a candidate from a Vesta loan record (or the parts of one the cache query returns). */
export function candidateFromVesta(vestaId: string, vLoan: Json): CallerCandidate {
  const borrowers = Array.isArray(vLoan.borrowers) ? (vLoan.borrowers as unknown[]).filter(isObj) : [];
  const prop = isObj(vLoan.subjectProperty) ? vLoan.subjectProperty : {};
  const addr = isObj(prop.address) ? prop.address : prop;
  const uniq = (xs: (string | null)[]) => Array.from(new Set(xs.filter((x): x is string => Boolean(x))));
  return {
    vestaId: vestaId.toLowerCase(),
    loanNumber: str(vLoan.loanNumber),
    firstName: str(borrowers[0]?.firstName),
    lastNames: uniq(borrowers.map((b) => nameKey(b.lastName))),
    emails: uniq(borrowers.map((b) => emailKey(b.emailAddress))),
    phones: uniq(borrowers.flatMap((b) => (Array.isArray(b.phoneNumbers) ? (b.phoneNumbers as unknown[]).filter(isObj).map((p) => phoneKey(p.number)) : []))),
    zip: zip5(addr.zipCode ?? addr.postalCode),
  };
}

export type CallerAnswers = {
  /** The number the call came from. */
  phone?: string | null;
  /** An email the caller said. */
  email?: string | null;
  loanLast4?: string | null;
  lastName?: string | null;
  zip?: string | null;
};

/** What the agent should ask for next. */
export type Ask = "loan_last4" | "last_name" | "property_zip";

export type LiveMatch =
  | { verified: true; candidate: CallerCandidate; by: string }
  | { verified: false; ask: Ask[]; reason: "need_more" | "no_match" };

/**
 * The live check during a call. A caller is verified only when the answers point at exactly one
 * loan and include something only the borrower should know:
 * - the phone they call from (or an email they say) is on the loan AND the last 4 of the loan
 *   number match, or
 * - the last 4 of the loan number, a borrower's last name and the property ZIP all match.
 * The answer never says which part was wrong, so it can't be used to probe a loan.
 */
export function matchCallerLive(a: CallerAnswers, candidates: CallerCandidate[]): LiveMatch {
  const phone = phoneKey(a.phone);
  const email = emailKey(a.email);
  const l4 = last4(a.loanLast4);
  const ln = nameKey(a.lastName);
  const zip = zip5(a.zip);

  const byContact = candidates.filter((c) => (phone && c.phones.includes(phone)) || (email && c.emails.includes(email)));
  const l4Match = (c: CallerCandidate) => Boolean(l4 && c.loanNumber && last4(c.loanNumber) === l4);

  if (l4) {
    const contactAndL4 = byContact.filter(l4Match);
    if (contactAndL4.length === 1) {
      const c = contactAndL4[0];
      const by = phone && c.phones.includes(phone) ? "Calling from the phone on the loan, and the last 4 of the loan number" : "Email on the loan, and the last 4 of the loan number";
      return { verified: true, candidate: c, by };
    }
    if (ln && zip) {
      const full = candidates.filter((c) => l4Match(c) && c.lastNames.includes(ln) && c.zip === zip);
      if (full.length === 1) return { verified: true, candidate: full[0], by: "Last 4 of the loan number, last name and property ZIP" };
      return { verified: false, ask: [], reason: "no_match" };
    }
    // The last 4 alone isn't enough (or didn't match the caller's phone): ask for name and ZIP.
    return { verified: false, ask: ["last_name", "property_zip"].filter((k) => (k === "last_name" ? !ln : !zip)) as Ask[], reason: "need_more" };
  }
  return { verified: false, ask: ["loan_last4"], reason: "need_more" };
}

/** "j•••@gmail.com", so the agent can confirm where the email goes without reading it out. */
export function maskEmail(email: string | null | undefined): string | null {
  const e = emailKey(email);
  if (!e) return null;
  const [user, domain] = e.split("@");
  return `${user[0]}•••@${domain}`;
}

/** Last 4 of the loan number if the call summary mentions one, e.g. "last four 4821". */
export function loanLast4FromText(text: string | null | undefined): string | null {
  const m = /\blast\s*(?:four|4)\b[^0-9]{0,40}(\d{4})\b/i.exec(text ?? "") ?? /\bloan\s*(?:number|#|no\.?)\D{0,20}(?:\d*?)(\d{4})\b/i.exec(text ?? "");
  return m ? m[1] : null;
}

export type CallRow = { id: string; call_id: string; phone: string | null; email: string | null; summary?: string | null; transcript?: string | null };

/**
 * After the call: which existing loan a call is about, for staff. The phone or email on the loan
 * is enough here (as for a support email), and the last 4 the caller gave picks between loans when
 * one phone is on several. Null when it matches no loan or can't tell which.
 */
export function matchCallToLoan(row: CallRow, candidates: CallerCandidate[]): { candidate: CallerCandidate; by: string } | null {
  const phone = phoneKey(row.phone);
  const email = emailKey(row.email);
  const hits = candidates.filter((c) => (phone && c.phones.includes(phone)) || (email && c.emails.includes(email)));
  if (!hits.length) return null;
  const by = (c: CallerCandidate) => (phone && c.phones.includes(phone) ? "Phone on the Vesta loan" : "Email on the Vesta loan");
  if (hits.length === 1) return { candidate: hits[0], by: by(hits[0]) };
  const l4 = loanLast4FromText(`${row.summary ?? ""}\n${row.transcript ?? ""}`);
  const picked = l4 ? hits.filter((c) => c.loanNumber && last4(c.loanNumber) === l4) : [];
  return picked.length === 1 ? { candidate: picked[0], by: `${by(picked[0])}, and the last 4 of the loan number` } : null;
}
