/**
 * New-application check (lib/vesta/new-apps.ts): one Vesta call every 5 minutes, so a new
 * application's welcome email reaches the Inbox within minutes instead of waiting for the
 * 30-minute sync. Called by netlify/functions/new-apps.mts with CRON_SECRET.
 */

import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { backgroundVestaEnv } from "@/lib/vesta/view-settings";
import { checkNewApplications } from "@/lib/vesta/new-apps";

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
  const r = await checkNewApplications(await backgroundVestaEnv());
  return NextResponse.json(r, { status: r.ok ? 200 : 502 });
}
