/**
 * Server side of the phone line's loan matching (rules in ./caller-match.ts).
 *
 * Reads the saved Vesta copy (vesta_loan_cache), never Vesta itself, so a call or a page load
 * costs one Supabase query. Status emails a caller asks for during a call are kept in
 * task_settings under "voice-request:<env>:<call or token id>", so this needs no new migration.
 */

import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { getSupabaseAdmin } from "../supabase/admin";
import type { VestaEnv } from "../vesta/config";
import { candidateFromVesta, type CallerCandidate } from "./caller-match";

const configured = () => Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);

// Per server instance, so a busy Inbox or a run of tool calls during one call is one query.
const memo = new Map<VestaEnv, { at: number; list: CallerCandidate[] }>();
const TTL_MS = 60_000;

/** Every HLA loan in the saved copy, reduced to borrower names, phones, emails, loan number and ZIP. */
export async function loadCallerCandidates(env: VestaEnv): Promise<CallerCandidate[]> {
  const hit = memo.get(env);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.list;
  if (!configured()) return [];
  const r = await getSupabaseAdmin()
    .from("vesta_loan_cache")
    .select("vesta_loan_id, borrowers:loan->borrowers, loanNumber:loan->>loanNumber, subjectProperty:loan->subjectProperty")
    .eq("vesta_env", env)
    .limit(5000);
  if (r.error) throw new Error(r.error.message);
  const list = (r.data ?? []).map((row) => candidateFromVesta(String(row.vesta_loan_id), row as Record<string, unknown>));
  memo.set(env, { at: Date.now(), list });
  return list;
}

/** The Vesta environment the phone line looks in (the same one the Vesta webhook uses). */
export const voiceEnv = (): VestaEnv => ((process.env.VOICE_VESTA_ENV ?? process.env.VESTA_WEBHOOK_ENV) === "prod" ? "prod" : "beta");

// ---- The verified-caller token the voice agent hands back to ask for the status email ----

const TOKEN_TTL_MS = 60 * 60_000;

function sign(secret: string, payload: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

/** A short-lived token that says "this caller was verified for this loan". */
export function verifiedToken(secret: string, env: VestaEnv, vestaId: string, now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ e: env, v: vestaId, x: now + TOKEN_TTL_MS, n: randomUUID().slice(0, 8) })).toString("base64url");
  return `${payload}.${sign(secret, payload)}`;
}

export function readVerifiedToken(secret: string, token: string, now = Date.now()): { env: VestaEnv; vestaId: string; id: string } | null {
  const [payload, sig] = String(token ?? "").split(".");
  if (!payload || !sig) return null;
  const want = Buffer.from(sign(secret, payload));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const p = JSON.parse(Buffer.from(payload, "base64url").toString()) as { e: VestaEnv; v: string; x: number; n: string };
    if (typeof p.x !== "number" || p.x < now) return null;
    return { env: p.e === "prod" ? "prod" : "beta", vestaId: String(p.v), id: String(p.n) };
  } catch {
    return null;
  }
}

// ---- Status emails asked for during a call ----

export type VoiceRequest = {
  key: string;
  env: VestaEnv;
  vestaId: string;
  callId: string | null;
  phone: string | null;
  by: string;
  at: string;
};

const KEY_PREFIX = "voice-request:";

/** Records that a verified caller asked for a status email. Once per call (or per token). */
export async function saveVoiceRequest(r: Omit<VoiceRequest, "key" | "at">, tokenId: string): Promise<string | null> {
  if (!configured()) return "Supabase isn't set up for the admin app.";
  const key = `${KEY_PREFIX}${r.env}:${r.callId ?? tokenId}`;
  const at = new Date().toISOString();
  const { error } = await getSupabaseAdmin()
    .from("task_settings")
    .upsert({ key, value: { ...r, at }, updated_by: "voice-agent", updated_at: at });
  return error ? error.message : null;
}

/** Status emails asked for by phone in the last `days` days. */
export async function loadVoiceRequests(env: VestaEnv, days = 7): Promise<VoiceRequest[]> {
  if (!configured()) return [];
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const { data, error } = await getSupabaseAdmin()
    .from("task_settings")
    .select("key, value, updated_at")
    .like("key", `${KEY_PREFIX}${env}:%`)
    .gte("updated_at", since)
    .order("updated_at", { ascending: false })
    .limit(500);
  if (error) return [];
  return (data ?? []).map((row) => ({ ...(row.value as Omit<VoiceRequest, "key">), key: String(row.key) }));
}
