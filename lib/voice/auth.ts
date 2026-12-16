/**
 * Shared-secret check for the voice agent's tool calls (xAI Voice Agent Builder "API request"
 * tools): Authorization: Bearer <VOICE_TOOL_SECRET>.
 */

import { timingSafeEqual } from "node:crypto";

/** Strips what tends to get pasted along with a token: "Bearer " (even twice), quotes, spaces. */
export function cleanToken(v: string | null | undefined): string {
  let t = String(v ?? "").trim();
  for (let i = 0; i < 3; i++) t = t.replace(/^Bearer[\s:]+/i, "").replace(/^["'`]+|["'`]+$/g, "").trim();
  return t;
}

export function voiceSecret(): string | null {
  return cleanToken(process.env.VOICE_TOOL_SECRET) || null;
}

/** Bearer token, or an X-Api-Key header, matching VOICE_TOOL_SECRET. */
export function authorized(req: Request, secret: string): boolean {
  const want = Buffer.from(secret);
  return [req.headers.get("authorization"), req.headers.get("x-api-key")].some((h) => {
    const got = Buffer.from(cleanToken(h));
    return got.length > 0 && got.length === want.length && timingSafeEqual(got, want);
  });
}

/** Reads a JSON body, or form fields, into a flat object of strings. */
export async function readArgs(req: Request): Promise<Record<string, string>> {
  const text = await req.text();
  let raw: unknown = {};
  try {
    raw = text ? JSON.parse(text) : {};
  } catch {
    raw = Object.fromEntries(new URLSearchParams(text));
  }
  // Some tool runners wrap the arguments: { arguments: {...} } or { parameters: {...} }.
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const inner = [o.arguments, o.parameters, o.args].find((v) => v && typeof v === "object") as Record<string, unknown> | undefined;
  const flat = { ...o, ...(inner ?? {}) };
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(flat)) if (typeof v === "string" || typeof v === "number") out[k] = String(v).trim();
  return out;
}

// Wrong answers allowed per caller (by phone, else by IP) before the agent stops looking.
const tries = new Map<string, { n: number; at: number }>();
const WINDOW_MS = 15 * 60_000;
export const MAX_MISSES = 5;

export function tooManyMisses(who: string): boolean {
  const t = tries.get(who);
  return Boolean(t && Date.now() - t.at < WINDOW_MS && t.n >= MAX_MISSES);
}

export function recordMiss(who: string): void {
  const t = tries.get(who);
  if (tries.size > 5000) tries.clear();
  tries.set(who, t && Date.now() - t.at < WINDOW_MS ? { n: t.n + 1, at: t.at } : { n: 1, at: Date.now() });
}
