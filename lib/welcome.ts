/**
 * The new-application welcome sequence (the first thing the bots do on a new loan).
 *
 *   1. Welcome email with Mark's video: thanks the borrower for applying and for choosing us.
 *   2. Details email: asks for what's still missing to price the loan, with a link to a page
 *      where the borrower fills it in.
 *   3. Pricing, 4. closing costs and 5. the summary email (borrower, LO on CC) follow once the
 *      pricing fields are in.
 *
 * Like every bot message, each email is a draft a person approves in the Inbox (Mark's rule,
 * Dec 2 2026: nothing goes out without a person). Draft ids are fixed per loan
 * (welcome-<vestaId>), so each email is reviewed and sent once per loan, never daily.
 */

import type { Loan } from "./types";
import type { Draft, Json } from "./drafts";
import { FIELD_LABEL, type FieldId, type Applied } from "./welcome-state";

const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

/**
 * The welcome video, set in Netlify. With a Mux playback ID (WELCOME_VIDEO_MUX_PLAYBACK_ID, from
 * the Mux dashboard; the asset's playback policy must be public) the link opens Mux's player page
 * and the email shows Mux's animated preview. Otherwise WELCOME_VIDEO_URL (YouTube links bring
 * their own thumbnail). With neither, the email goes out without a video.
 */
export function welcomeVideo(): { url: string; thumbnail: string | null } | null {
  const mux = process.env.WELCOME_VIDEO_MUX_PLAYBACK_ID?.trim();
  if (mux && /^[A-Za-z0-9]{10,80}$/.test(mux)) return muxVideo(mux);
  const url = process.env.WELCOME_VIDEO_URL?.trim();
  if (!url || !/^https:\/\//.test(url)) return null;
  const thumb = process.env.WELCOME_VIDEO_THUMBNAIL_URL?.trim();
  return { url, thumbnail: thumb && /^https:\/\//.test(thumb) ? thumb : youTubeThumb(url) };
}

/** Mux: the hosted player page, and an animated preview for the email (a still where GIFs don't play). */
export function muxVideo(playbackId: string): { url: string; thumbnail: string } {
  const id = encodeURIComponent(playbackId);
  const thumb = process.env.WELCOME_VIDEO_MUX_STILL === "true" ? `https://image.mux.com/${id}/thumbnail.jpg?width=1088` : `https://image.mux.com/${id}/animated.gif?width=544&fps=12`;
  return { url: `https://player.mux.com/${id}`, thumbnail: thumb };
}

/** YouTube gives every video a still image, so a YouTube link needs no separate thumbnail. */
export function youTubeThumb(url: string): string | null {
  const m = /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/)|youtu\.be\/)([\w-]{11})/.exec(url);
  return m ? `https://img.youtube.com/vi/${m[1]}/hqdefault.jpg` : null;
}

/** The line in the email body that carries the video. The HTML email shows it as a thumbnail with a play button. */
export const VIDEO_LINE_PREFIX = "Watch a short welcome from your loan officer:";

/** A Vesta loan that is a new application: still in Origination. */
export function isNewApplication(loan: Loan, vLoan: Json): boolean {
  const stage = str(vLoan.currentLoanStage) ?? loan.vestaStage ?? "";
  return /^origination$/i.test(stage);
}

/** The loan officer as Vesta has them, for the sign-off. */
export function loanOfficer(vLoan: Json): { name: string; nmls: string | null; email: string | null; phone: string | null } | null {
  const lo = vLoan.loanOriginator;
  if (!isObj(lo)) return null;
  const name = str(lo.fullName);
  return name ? { name, nmls: str(lo.nmlsId), email: str(lo.email), phone: str(lo.phoneNumber) } : null;
}

export const welcomeDraftId = (vestaId: string) => `welcome-${vestaId.toLowerCase()}`;

/** Step 1: the welcome email with the video. */
export function welcomeDraft(loan: Loan, vLoan: Json, reviewer: Draft["reviewer"]): Draft {
  const borrower = Array.isArray(vLoan.borrowers) ? (vLoan.borrowers as Json[])[0] : undefined;
  const first = str(borrower?.firstName) ?? loan.name.split(" ")[0] ?? "there";
  const email = str(borrower?.emailAddress);
  const lo = loanOfficer(vLoan);
  const video = welcomeVideo();
  const purchase = /purchase/i.test(str(vLoan.loanPurpose) ?? loan.purpose);
  const loName = lo?.name ?? "your loan officer";
  const body = [
    `Hi ${first},`,
    `Thank you for applying with HomeLoanAgents, and for trusting us with your ${purchase ? "home purchase" : "loan"}. We know you had choices, and we don't take it lightly.`,
    `${loName}${lo?.nmls ? ` (NMLS #${lo.nmls})` : ""} is your loan officer and will be with you from here to closing. Our team and our assistants handle the busywork, so you always know where things stand.`,
    ...(video ? [`${VIDEO_LINE_PREFIX} ${video.url}`] : []),
    "What happens next: we'll look over your application today. If we need anything else to find your best options, we'll send you a short, secure link to fill it in. You'll get an update from us every day until you close.",
    "Reply to this email with any questions, or write to support@homeloanagents.com. A real person reads every reply.",
    "The HomeLoanAgents team",
  ].join("\n\n");
  return {
    id: welcomeDraftId(loan.id.replace(/^v-/, "")),
    loanId: loan.id,
    taskType: "Welcome",
    bot: "Concierge",
    channel: "Email",
    reviewer,
    to: email,
    subject: "Thank you for choosing HomeLoanAgents",
    body,
    ...(email
      ? video
        ? { monitor: "passed" as const }
        : { monitor: "passed" as const, note: "No welcome video set (WELCOME_VIDEO_MUX_PLAYBACK_ID or WELCOME_VIDEO_URL), so this goes without one." }
      : { monitor: "blocked" as const, note: "No borrower email in Vesta, so this can't be sent." }),
  };
}

// ── step 2: ask for what's missing ──


export const detailsDraftId = (vestaId: string) => `details-${vestaId.toLowerCase()}`;

const FIELD_ASK: Record<FieldId, string> = {
  citizenship: "Your citizenship or residency status",
  occupancy: "Whether the home will be your main home, a second home or an investment",
  creditScore: "Your estimated credit score (a range is fine; we don't pull credit for this)",
  monthlyIncome: "Your monthly income before taxes",
  monthlyDebts: "Your monthly debt payments (car, student loans, credit card minimums)",
  military: "Whether you've served in the military (you may qualify for a VA loan)",
  phone: "The best phone number to reach you",
};

/** Step 2: the email with the link to the details page. Blocked without a link. */
export function detailsDraft(loan: Loan, vLoan: Json, missing: FieldId[], link: string | null, reviewer: Draft["reviewer"]): Draft {
  const borrower = Array.isArray(vLoan.borrowers) ? (vLoan.borrowers as Json[])[0] : undefined;
  const first = str(borrower?.firstName) ?? loan.name.split(" ")[0] ?? "there";
  const email = str(borrower?.emailAddress);
  const body = [
    `Hi ${first},`,
    "Thanks again for your application. To find the loan program with the lowest payment for you, we need a few more details:",
    missing.map((f) => `- ${FIELD_ASK[f]}`).join("\n"),
    `It takes about two minutes. Fill it in here: ${link ?? "(link)"}`,
    "The link is just for you and works for 14 days. If you'd rather, reply to this email with the answers.",
    "The HomeLoanAgents team",
  ].join("\n\n");
  const problem = !email ? "No borrower email in Vesta, so this can't be sent." : !link ? "The details link can't be made: set BORROWER_LINK_SECRET (32+ characters) in Netlify." : null;
  return {
    id: detailsDraftId(loan.id.replace(/^v-/, "")),
    loanId: loan.id,
    taskType: "Details request",
    bot: "Intake",
    channel: "Email",
    reviewer,
    to: email,
    subject: "A few quick details to find your best loan",
    body,
    ...(problem ? { monitor: "blocked" as const, note: problem } : { monitor: "passed" as const, note: `Asks for: ${missing.map((f) => FIELD_LABEL[f]).join(", ")}.` }),
  };
}

// ── step 5: the summary to the borrower, LO on CC ──

export const summaryDraftId = (vestaId: string, quoteId: string) => `summary-${vestaId.toLowerCase()}-${quoteId.slice(0, 8)}`;

const usd = (n: number | null | undefined, cents = false) =>
  typeof n === "number" ? new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: cents ? 2 : 0 }).format(n) : null;

/** Points as the borrower sees them: a cost, a credit, or no points. */
export function pointsText(points: number, amount: number | null): string {
  const p = Math.round(points * 1000) / 1000;
  if (Math.abs(p) < 0.0005) return "no points (par pricing)";
  const dollars = amount ? usd((Math.abs(p) / 100) * amount) : null;
  return p > 0 ? `${p} points${dollars ? ` (${dollars})` : ""} paid by you` : `a lender credit of ${Math.abs(p)} points${dollars ? ` (${dollars})` : ""}`;
}

export function summaryDraft(loan: Loan, vLoan: Json, applied: Applied): Draft {
  const borrower = Array.isArray(vLoan.borrowers) ? (vLoan.borrowers as Json[])[0] : undefined;
  const first = str(borrower?.firstName) ?? loan.name.split(" ")[0] ?? "there";
  const email = str(borrower?.emailAddress);
  const lo = loanOfficer(vLoan);
  const q = applied.quote;
  const amount = typeof vLoan.loanAmount === "number" ? vLoan.loanAmount : null;
  const years = Math.round(q.termMonths / 12);
  const lines = [
    `- Program: ${q.programName.replace(/^\S+\s+(?=Conv|Non-Conv|FHA|VA|USDA|Jumbo)/, "")}, ${years}-year fixed`,
    `- Interest rate: ${q.rate}%${q.apr ? ` (APR ${q.apr}%)` : ""}`,
    `- Price: ${pointsText(q.points, amount)}`,
    `- Monthly principal and interest: ${usd(q.payment, true)}`,
    ...(amount ? [`- Loan amount: ${usd(amount)}`] : []),
    ...(applied.fees?.total ? [`- Estimated closing costs: ${usd(applied.fees.total)}`] : []),
    ...(applied.fees?.cashToClose ? [`- Estimated cash to close: ${usd(applied.fees.cashToClose)}`] : []),
  ];
  const body = [
    `Hi ${first},`,
    `We priced your loan across our lenders and picked the program with the lowest monthly payment at or near par pricing (no points, or close to it). Here's what we found today:`,
    lines.join("\n"),
    "This rate is not locked, so it can change until we lock it. It is not a Loan Estimate: your official Loan Estimate will follow with every fee itemized. The monthly payment above doesn't include taxes, insurance or mortgage insurance.",
    `${lo ? `${lo.name}, your loan officer, is copied here.` : "Your loan officer is copied here."} Reply with any questions, or tell us if you'd like to compare a different term or pay points for a lower rate.`,
    "The HomeLoanAgents team",
  ].join("\n\n");
  return {
    id: summaryDraftId(loan.id.replace(/^v-/, ""), q.quoteId),
    loanId: loan.id,
    taskType: "Pricing summary",
    bot: "Lock & Pricing",
    channel: "Email",
    reviewer: "Mark",
    to: email,
    cc: lo?.email ?? null,
    subject: "Your loan program, rate and price",
    body,
    ...(email ? { monitor: "flagged" as const, note: "Rate, price and payment: Mark approves." } : { monitor: "blocked" as const, note: "No borrower email in Vesta, so this can't be sent." }),
  };
}
