/**
 * Voice agent tool: find the caller's loan.
 * POST https://admin.homeloanagents.com/api/webhooks/voice/find-loan
 * Authorization: Bearer <VOICE_TOOL_SECRET>
 * Body: { caller_phone?, loan_last4?, last_name?, property_zip?, email?, call_id? }
 *
 * Answers with what the agent should do next. On a match it returns the borrower's first name,
 * a masked email on file and a token for /status-email. It never returns loan details, so
 * nothing about the loan is said on the phone.
 */

import { NextResponse } from "next/server";
import { loadCallerCandidates, verifiedToken, voiceEnv } from "@/lib/support/callers";
import { maskEmail, matchCallerLive } from "@/lib/support/caller-match";
import { phoneKey } from "@/lib/support/keys";
import { authorized, readArgs, recordMiss, tooManyMisses, voiceSecret } from "@/lib/voice/auth";

export const dynamic = "force-dynamic";

const SUPPORT = "support@homeloanagents.com";
const ASK_TEXT: Record<string, string> = {
  loan_last4: "the last four digits of their loan number",
  last_name: "their last name as it is on the loan",
  property_zip: "the ZIP code of the property",
};

/**
 * Health check for setting up the tool: GET with the same Bearer token. Says which Vesta
 * environment the phone line looks in and how many saved loans it can match against.
 */
export async function GET(req: Request) {
  const secret = voiceSecret();
  if (!secret) return NextResponse.json({ ok: false, error: "VOICE_TOOL_SECRET isn't set on this site" }, { status: 503 });
  if (!authorized(req, secret)) return NextResponse.json({ ok: false, error: "unauthorized: the Bearer token doesn't match VOICE_TOOL_SECRET" }, { status: 401 });
  try {
    const list = await loadCallerCandidates(voiceEnv());
    return NextResponse.json({
      ok: true,
      env: voiceEnv(),
      loans: list.length,
      withPhone: list.filter((c) => c.phones.length).length,
      withLoanNumber: list.filter((c) => c.loanNumber).length,
      withEmail: list.filter((c) => c.emails.length).length,
    });
  } catch (err) {
    return NextResponse.json({ ok: false, env: voiceEnv(), error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const secret = voiceSecret();
  if (!secret) return NextResponse.json({ error: "VOICE_TOOL_SECRET isn't set" }, { status: 503 });
  if (!authorized(req, secret)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const a = await readArgs(req);
  const phone = a.caller_phone ?? a.phone ?? a.from ?? null;
  const who = phoneKey(phone) ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";

  if (tooManyMisses(who)) {
    return NextResponse.json({
      found: false,
      verified: false,
      say: `I'm not able to find that loan from here. For your privacy I'll stop looking on this call. You can email ${SUPPORT} from the email on your application and our team will reply with your status, or a team member can follow up with you.`,
    });
  }

  let candidates;
  try {
    candidates = await loadCallerCandidates(voiceEnv());
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    console.error("voice find-loan: candidates failed", reason);
    return NextResponse.json({
      found: false,
      verified: false,
      reason: `lookup_failed: ${reason}`,
      say: `I can't look up loans right now. You can email ${SUPPORT} and our team will reply with your status, or I can have a team member follow up with you.`,
    });
  }

  const m = matchCallerLive({ phone, email: a.email, loanLast4: a.loan_last4 ?? a.last4, lastName: a.last_name, zip: a.property_zip ?? a.zip }, candidates);
  if (m.verified) {
    const hint = maskEmail(m.candidate.emails[0]);
    console.info("voice find-loan verified", { call_id: a.call_id ?? null, vesta_id: m.candidate.vestaId, by: m.by });
    return NextResponse.json({
      found: true,
      verified: true,
      first_name: m.candidate.firstName,
      email_on_file: hint,
      has_email_on_file: Boolean(hint),
      lookup_token: verifiedToken(secret, voiceEnv(), m.candidate.vestaId),
      say: hint
        ? `Thanks${m.candidate.firstName ? `, ${m.candidate.firstName}` : ""}. I found your loan. I can have our team email you a status update at the email we have on file, ${hint.replace("•••", " dot dot dot ")}. Would you like that?`
        : `Thanks${m.candidate.firstName ? `, ${m.candidate.firstName}` : ""}. I found your loan, but there's no email on file for it, so a team member will follow up with you.`,
    });
  }

  if (m.reason === "no_match") {
    recordMiss(who);
    console.info("voice find-loan no_match", { call_id: a.call_id ?? null, phone_last4: phoneKey(phone)?.slice(-4) ?? null });
    return NextResponse.json({
      found: false,
      verified: false,
      say: `I couldn't match that to a loan. You can try once more, or email ${SUPPORT} from the email on your application and our team will reply with your status.`,
    });
  }

  return NextResponse.json({
    found: false,
    verified: false,
    ask: m.ask,
    say: `To find your loan, please ask the caller for ${m.ask.map((k) => ASK_TEXT[k]).join(" and ")}, then call find_loan again with everything they've told you.`,
  });
}
