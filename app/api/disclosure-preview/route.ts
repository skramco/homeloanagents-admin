/**
 * Downloads a DocMagic disclosure preview so a person can check it before sending.
 * Signed-in people only (the middleware also guards every /api route except cron and webhooks).
 * GET /api/disclosure-preview?loan=v-<vestaId>&job=<jobId>
 */

import { cookies } from "next/headers";
import { SESSION_COOKIE, verifySessionValue } from "@/lib/session";
import { vestaFetch } from "@/lib/vesta/config";

const GUID = /^[0-9a-f-]{36}$/i;

export async function GET(req: Request) {
  const me = await verifySessionValue((await cookies()).get(SESSION_COOKIE)?.value);
  if (!me) return new Response("Sign in again.", { status: 401 });
  const url = new URL(req.url);
  const loan = url.searchParams.get("loan") ?? "";
  const job = url.searchParams.get("job") ?? "";
  const vestaId = loan.replace(/^v-/i, "");
  if (!GUID.test(vestaId) || !GUID.test(job)) return new Response("Bad request.", { status: 400 });
  const res = await vestaFetch(`/loans/${encodeURIComponent(vestaId)}/disclosures/preview/${encodeURIComponent(job)}/download`, { headers: { Accept: "*/*" } });
  if (!res.ok) return new Response(`Vesta answered ${res.status}: ${(await res.text()).slice(0, 300)}`, { status: 502 });
  const type = res.headers.get("content-type") || "application/octet-stream";
  const ext = /pdf/i.test(type) ? "pdf" : /zip/i.test(type) ? "zip" : "bin";
  return new Response(res.body, {
    headers: {
      "Content-Type": type,
      "Content-Disposition": res.headers.get("content-disposition") || `inline; filename="disclosure-preview-${job.slice(0, 8)}.${ext}"`,
      "Cache-Control": "no-store",
    },
  });
}
