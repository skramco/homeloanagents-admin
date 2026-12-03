/**
 * The pipeline sync (lib/vesta/sync.ts): reads the HLA pipeline view (one Vesta call per page of
 * 50), saves it for pages and the other jobs, and refetches details only for loans that changed.
 * Called every 30 minutes by netlify/functions/sync-hla-loans.mts with CRON_SECRET.
 */

import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { backgroundVestaEnv } from "@/lib/vesta/view-settings";
import { syncPipeline } from "@/lib/vesta/sync";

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
  const r = await syncPipeline(env);
  return NextResponse.json(r, { status: r.ok ? 200 : 502 });
}
