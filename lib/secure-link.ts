/**
 * The borrower's secure link for sensitive application items (SSN, property address). Mark,
 * 2026-12-16: the borrower should be able to fill these in, not only the team.
 *
 * The link carries no data: a signed token names the loan and expires in 7 days. The page asks only
 * for what Vesta is still missing, and its answers go straight to Vesta. Nothing is stored in the
 * admin, and the log keeps the SSN's last 4 only. The page can fill an empty item; it can never
 * change one Vesta already has, so an old or forwarded link can't overwrite the loan.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import type { VestaEnv } from "./vesta/config";

const LINK_DAYS = 7;
const secret = () => process.env.BORROWER_LINK_SECRET || process.env.ADMIN_SESSION_SECRET || "";
const sign = (payload: string) => createHmac("sha256", secret()).update(`secure:${payload}`).digest("base64url").slice(0, 32);

export function secureToken(env: VestaEnv, vestaId: string, now = Date.now()): string | null {
  if (secret().length < 32) return null;
  const payload = Buffer.from(`${env}.${vestaId.toLowerCase()}.${Math.floor(now / 1000) + LINK_DAYS * 86400}`).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

export function readSecureToken(token: string, now = Date.now()): { env: VestaEnv; vestaId: string } | null {
  const [payload, sig] = String(token ?? "").split(".");
  if (!payload || !sig || secret().length < 32) return null;
  const want = sign(payload);
  if (want.length !== sig.length || !timingSafeEqual(Buffer.from(want), Buffer.from(sig))) return null;
  const [env, vestaId, exp] = Buffer.from(payload, "base64url").toString().split(".");
  if ((env !== "beta" && env !== "prod") || !/^[0-9a-f-]{36}$/.test(vestaId ?? "") || !(Number(exp) * 1000 > now)) return null;
  return { env, vestaId };
}

export function secureLink(env: VestaEnv, vestaId: string): string | null {
  const t = secureToken(env, vestaId);
  const base = (process.env.BORROWER_LINK_BASE || process.env.URL || "https://admin.homeloanagents.com").replace(/\/+$/, "");
  return t ? `${base}/secure/${t}` : null;
}

export const secureDraftId = (vestaId: string, day: string) => `secure-${vestaId.toLowerCase()}-${day}`;
export const LINK_DAYS_TEXT = `${LINK_DAYS} days`;
