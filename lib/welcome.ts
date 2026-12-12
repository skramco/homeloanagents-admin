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

const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

/** The welcome video, set in Netlify. Without WELCOME_VIDEO_URL the email goes out without one. */
export function welcomeVideo(): { url: string; thumbnail: string | null } | null {
  const url = process.env.WELCOME_VIDEO_URL?.trim();
  if (!url || !/^https:\/\//.test(url)) return null;
  const thumb = process.env.WELCOME_VIDEO_THUMBNAIL_URL?.trim();
  return { url, thumbnail: thumb && /^https:\/\//.test(thumb) ? thumb : youTubeThumb(url) };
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
        : { monitor: "passed" as const, note: "No welcome video set (WELCOME_VIDEO_URL), so this goes without one." }
      : { monitor: "blocked" as const, note: "No borrower email in Vesta, so this can't be sent." }),
  };
}
