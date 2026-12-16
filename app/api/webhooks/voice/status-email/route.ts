/**
 * Voice agent tool: the verified caller wants a status email.
 * POST https://admin.homeloanagents.com/api/webhooks/voice/status-email
 * Authorization: Bearer <VOICE_TOOL_SECRET>
 * Body: { lookup_token, call_id?, caller_phone? }
 *
 * Queues a status email to the email already on the loan. It shows in the Inbox (Questions) for
 * a person to approve, per the autonomy rule that anything reaching the borrower needs a click.
 */

import { NextResponse } from "next/server";
import { readVerifiedToken, saveVoiceRequest } from "@/lib/support/callers";
import { authorized, readArgs, voiceSecret } from "@/lib/voice/auth";

export const dynamic = "force-dynamic";

const SUPPORT = "support@homeloanagents.com";

export async function POST(req: Request) {
  const secret = voiceSecret();
  if (!secret) return NextResponse.json({ error: "VOICE_TOOL_SECRET isn't set" }, { status: 503 });
  if (!authorized(req, secret)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const a = await readArgs(req);
  const t = readVerifiedToken(secret, a.lookup_token ?? a.token ?? "");
  if (!t) {
    return NextResponse.json({ queued: false, say: "I need to find the loan first. Call find_loan again, then try this once the caller is verified." });
  }
  const problem = await saveVoiceRequest({ env: t.env, vestaId: t.vestaId, callId: a.call_id || null, phone: a.caller_phone || null, by: "Phone call" }, t.id);
  if (problem) {
    console.error("voice status-email: not saved", problem);
    return NextResponse.json({ queued: false, say: `I wasn't able to queue that just now. Please email ${SUPPORT} and our team will reply with your status.` });
  }
  console.info("voice status-email queued", { call_id: a.call_id ?? null, vesta_id: t.vestaId });
  return NextResponse.json({
    queued: true,
    say: `Got it. I've asked our team to email your status update to the email on file. They'll review your loan and send it shortly. Anytime you want an update, you can also email ${SUPPORT} and we'll reply with where your loan is.`,
  });
}
