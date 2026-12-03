/**
 * Daily digest for staff at 7 AM Pacific. Netlify calls it at 14:00 and 15:00 UTC (so it lands
 * at 7 AM in both PDT and PST); it sends only when it's the 7 o'clock hour in Los Angeles, and
 * only once a day. Off unless DIGEST_TO is set. Called with CRON_SECRET.
 */

import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { backgroundVestaEnv } from "@/lib/vesta/view-settings";
import { sendDigest } from "@/lib/digest";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function authorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  const given = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!secret || given.length !== secret.length) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(secret));
}

export async function POST(req: Request) {
  if (!authorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const env = await backgroundVestaEnv();
  const force = new URL(req.url).searchParams.get("force") === "1";
  const hour = Number(new Date().toLocaleString("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", hour12: false }));
  if (!force && hour !== 7) return NextResponse.json({ ok: true, note: `It's ${hour}:00 in Los Angeles; the digest goes at 7.` });
  return NextResponse.json({ ok: true, note: await sendDigest(env, { force }) });
}
