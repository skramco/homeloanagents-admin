/**
 * The two application items that are sensitive or easy to miss: the borrower's SSN and the
 * property address (Mark, 2026-12-16: "you told me 2 pieces of information were missing but didn't
 * give me the option to fill them in... should the borrower be able to fill them in too?").
 * A person fills them on the loan page, or emails the borrower a secure link. Either way they go
 * straight to Vesta: the admin never stores the SSN, and logs only its last 4. Browser-safe.
 */

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");

export type Gap = "ssn" | "address";
export type Address = { line: string; city: string; state: string; zip: string };

export const STATES = "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split(" ");

const borrower = (vLoan: Json): Json => (Array.isArray(vLoan.borrowers) && isObj(vLoan.borrowers[0]) ? (vLoan.borrowers[0] as Json) : {});

/** What's missing of the two: SSN on the first borrower, street address on the property. */
export function appGaps(vLoan: unknown): Gap[] {
  if (!isObj(vLoan)) return [];
  const out: Gap[] = [];
  if (!s(borrower(vLoan).taxIdentifier).replace(/\D/g, "")) out.push("ssn");
  const prop = isObj(vLoan.subjectProperty) ? vLoan.subjectProperty : {};
  const addr = isObj(prop.address) ? prop.address : {};
  if (!s(addr.line) && !s(addr.fullStreetAddress)) out.push("address");
  return out;
}

/** Last 4 of the SSN on file, for display ("•••-••-1234"), or null. Never the whole number. */
export function ssnLast4(vLoan: unknown): string | null {
  if (!isObj(vLoan)) return null;
  const d = s(borrower(vLoan).taxIdentifier).replace(/\D/g, "");
  return d.length >= 4 ? d.slice(-4) : null;
}

/** A US SSN or ITIN: 9 digits, not all zeros in a group, not 666 or 9xx for an SSN. */
export function parseSsn(raw: string): { ok: true; value: string; type: "SocialSecurityNumber" | "IndividualTaxpayerIdentificationNumber" } | { ok: false; error: string } {
  const d = raw.replace(/\D/g, "");
  if (d.length !== 9) return { ok: false, error: "Enter all 9 digits of the Social Security number." };
  const [a, b, c] = [d.slice(0, 3), d.slice(3, 5), d.slice(5)];
  if (a === "000" || b === "00" || c === "0000" || a === "666") return { ok: false, error: "That isn't a valid Social Security number. Check the digits." };
  const type = a.startsWith("9") ? "IndividualTaxpayerIdentificationNumber" : "SocialSecurityNumber";
  return { ok: true, value: `${a}-${b}-${c}`, type };
}

export function parseAddress(a: Partial<Address>): { ok: true; value: Address } | { ok: false; error: string } {
  const line = s(a.line).slice(0, 120);
  const city = s(a.city).slice(0, 60);
  const state = s(a.state).toUpperCase();
  const zip = s(a.zip);
  if (!line || !/\d/.test(line)) return { ok: false, error: "Enter the street address with the house number." };
  if (!city) return { ok: false, error: "Enter the city." };
  if (!STATES.includes(state)) return { ok: false, error: "Pick the state." };
  if (!/^\d{5}(-?\d{4})?$/.test(zip)) return { ok: false, error: "Enter a 5-digit ZIP code." };
  return { ok: true, value: { line, city, state, zip: zip.slice(0, 5) } };
}

/** PATCH /loans/{id}/borrowers/{borrowerId} */
export const ssnBody = (p: { value: string; type: string }) => ({ taxIdentifier: p.value, taxIdentifierType: p.type });
/** PATCH /loans/{id}/subject-property */
export const addressBody = (a: Address) => ({ address: { line: a.line, city: a.city, stateCode: a.state, zipCode: a.zip } });

const ASK: Record<Gap, string> = {
  ssn: "Your Social Security number (we need it for your Loan Estimate and credit report)",
  address: "The address of the home you're buying or refinancing",
};

/** The secure-link email to the borrower. The link page asks for the items itself; the email never carries them. */
export function secureEmail(first: string | null, gaps: Gap[], link: string | null, days: string): { subject: string; body: string } {
  return {
    subject: "Finish your application securely",
    body: [
      `Hi ${first || "there"},`,
      "Your application is almost complete. We still need:",
      gaps.map((g) => `- ${ASK[g]}`).join("\n"),
      `For your security, please don't send these by email. Enter them on this secure page instead, and they go straight into your loan file: ${link ?? "(link)"}`,
      `The link is just for you and works for ${days}. Questions? Reply to this email or call us at (417) 524-3687.`,
      "The HomeLoanAgents team",
    ].join("\n\n"),
  };
}
