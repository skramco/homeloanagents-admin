/**
 * Finds proof in the Vesta loan that a document was delivered to the borrower.
 * Vesta keeps one LoanDelivery per document sent (Loan.loanDeliveries: deliveryType, sentTimestamp,
 * disclosureStatus or manualDisclosureStatus, borrowerReceiptEvents), and a few "initial sent"
 * dates on the loan itself. Browser-safe and pure, so it is tested without Vesta.
 */

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

/** Dates on the loan that Vesta fills when the first copy goes out, by delivery type. */
const LOAN_DATE: Record<string, string> = {
  HomeLoanToolkit: "homeLoanToolkitInitialSentDate",
  HomeCounselingDisclosure: "homeCounselingDisclosureInitialSentDate",
  AppraisalDisclosure: "appraisalDisclosureInitialSentDate",
  Appraisal: "appraisalInitialSentDate",
  FloodNotice: "floodNoticeInitialSentDate",
  ClosingDisclosure: "firstClosingDisclosureDeliverySentDate",
  Texas12DayNotice: "initialTexas12DayNoticeSentDate",
};

const GOOD = new Set(["Sent", "Completed"]);

export type DeliveryFound = { found: true; type: string; sentAt: string; how: string; receivedAt: string | null; signedAt: string | null; deliveryId: string | null };
export type DeliveryCheck = DeliveryFound | { found: false; why: string };

const day = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso.slice(0, 10) : d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/Los_Angeles" });
};

/** The earliest good delivery of any of these types, or why there isn't one. */
export function findDelivery(vLoan: unknown, types: string[]): DeliveryCheck {
  if (!isObj(vLoan)) return { found: false, why: "The Vesta loan couldn't be read." };
  const list = Array.isArray(vLoan.loanDeliveries) ? vLoan.loanDeliveries.filter(isObj) : [];
  const hits: DeliveryFound[] = [];
  const failed: string[] = [];
  for (const d of list) {
    const type = str(d.deliveryType);
    if (!type || !types.includes(type)) continue;
    // A Loan Estimate counts for the SSPL only when Vesta says the SSPL went with it.
    if (type === "LoanEstimate" && types[0] === "SSPL" && d.ssplDelivered !== true) continue;
    const status = str(d.disclosureStatus) ?? str(d.manualDisclosureStatus);
    const sent = str(d.sentTimestamp) ?? str(d.createdAt);
    if (status && !GOOD.has(status) && status !== "Generated") {
      failed.push(`${type} ${status.toLowerCase()}`);
      continue;
    }
    if (!sent || status === "Generated") continue;
    const receipts = (Array.isArray(d.borrowerReceiptEvents) ? d.borrowerReceiptEvents.filter(isObj) : []);
    const first = (k: string) => receipts.map((r) => str(r[k])).filter((v): v is string => Boolean(v)).sort()[0] ?? null;
    hits.push({ found: true, type, sentAt: sent, how: str(d.manualDisclosureStatus) ? "recorded outside Vesta" : "through Vesta", receivedAt: first("receivedTimestamp"), signedAt: first("signedTimestamp"), deliveryId: str(d.id) });
  }
  if (hits.length) return hits.sort((a, b) => a.sentAt.localeCompare(b.sentAt))[0];
  for (const t of types) {
    const k = LOAN_DATE[t];
    const v = k ? str(vLoan[k]) : null;
    if (v) return { found: true, type: t, sentAt: v, how: "through Vesta", receivedAt: null, signedAt: null, deliveryId: null };
  }
  return { found: false, why: failed.length ? `Vesta shows it ${failed[0]}, so it needs to go out again.` : "Vesta has no record of it going out yet." };
}

/** The note the bot leaves on the Vesta loan. */
export function deliveryNote(label: string, d: DeliveryFound): string {
  const parts = [`${label} delivered ${d.how} on ${day(d.sentAt)}`];
  if (d.receivedAt) parts.push(`received ${day(d.receivedAt)}`);
  if (d.signedAt) parts.push(`signed ${day(d.signedAt)}`);
  return `${parts.join(", ")}.`;
}

/** Body for POST /loans/{loanId}/disclosures/external-deliveries: a delivery made outside Vesta. */
export function externalDeliveryBody(type: string, sentAt: string, borrowerIds: string[], received: boolean): Json {
  const ts = new Date(`${sentAt.slice(0, 10)}T17:00:00Z`).toISOString();
  return {
    deliveryType: type,
    sentTimestamp: ts,
    manualDisclosureStatus: received ? "Completed" : "Sent",
    ...(received ? { borrowerReceiptEvents: borrowerIds.map((borrowerId) => ({ borrowerId, receivedTimestamp: ts })) } : {}),
  };
}
