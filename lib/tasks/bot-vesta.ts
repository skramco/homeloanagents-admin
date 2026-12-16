/**
 * How a bot does work in Vesta through the API: it acts as the Vesta user assigned to it on the
 * Bots page, sent as the x-userId header. Vesta's own history shows only that user, so every
 * call is written to our append-only task log as "bot X, acting as Vesta user Y, through the API".
 *
 * Guard rails, checked before any call:
 * - the bot is switched on and allowed to act ("Act, a person spot-checks" or "Act on its own");
 * - it has a Vesta user assigned;
 * - the call isn't a licensed decision. Underwriting decisions and rate lock or extension
 *   requests stay with people, so a bot can never produce a sign-off in Vesta.
 */

import { getSupabaseAdmin } from "../supabase/admin";
import { vestaFetch, type VestaEnv } from "../vesta/config";
import type { BotSettings } from "./store";

export const VESTA_USER_HEADER = "x-userId";

/** Calls a bot may never make: licensed decisions and pricing commitments. */
const DENIED: { re: RegExp; why: string }[] = [
  { re: /underwriter-decision/i, why: "Underwriting decisions are made by the underwriter, not a bot." },
  { re: /request-rate-lock|request-extension|\/lock\b/i, why: "Rate locks and extensions need Mark." },
];

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isVestaUserId = (v: string) => GUID.test(v.trim());

type BotUsers = Pick<BotSettings, "vesta_user_id" | "vesta_user_name" | "vesta_prod_user_id" | "vesta_prod_user_name">;

/** The Vesta user a bot acts as in this environment. BETA and PROD have different user IDs. */
export function vestaUserFor(bot: BotUsers | undefined, env: VestaEnv): { id: string; name: string | null } | null {
  const id = env === "prod" ? bot?.vesta_prod_user_id : bot?.vesta_user_id;
  if (!id || !isVestaUserId(id)) return null;
  return { id: id.trim(), name: (env === "prod" ? bot?.vesta_prod_user_name : bot?.vesta_user_name) ?? null };
}

/** Why this bot can't make this Vesta call, or null when it can. */
export function botCallBlocker(bot: (Pick<BotSettings, "enabled" | "autonomy"> & BotUsers) | undefined, method: string, path: string, env: VestaEnv): string | null {
  if (!bot?.enabled) return "The bot is switched off.";
  if (bot.autonomy !== "act" && bot.autonomy !== "act_with_review") return "The bot is set to draft only, so it doesn't change anything in Vesta.";
  if (!vestaUserFor(bot, env)) return `The bot has no ${env.toUpperCase()} Vesta user to act as. Set one in Settings, Bots.`;
  if (method.toUpperCase() !== "GET") for (const d of DENIED) if (d.re.test(path)) return d.why;
  return null;
}

export type BotCallResult = { ok: true; status: number; data: unknown } | { ok: false; status: number | null; error: string };

/** One Vesta API call by a bot, as its Vesta user, logged whatever happens. */
export async function vestaAsBot(args: {
  bot: BotSettings & { name?: string };
  loanRef: string;
  templateId?: string | null;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  body?: unknown;
  env: VestaEnv;
}): Promise<BotCallResult> {
  const { bot, method, path } = args;
  const user = vestaUserFor(bot, args.env);
  const blocker = botCallBlocker(bot, method, path, args.env);
  const log = (status: number | null, error: string | null) =>
    getSupabaseAdmin()
      .from("loan_task_events")
      .insert({
        loan_ref: args.loanRef,
        template_id: args.templateId ?? null,
        kind: "vesta_api",
        actor: `bot:${bot.id}`,
        detail: { bot: bot.id, acting_as_vesta_user: user?.id ?? null, acting_as_name: user?.name ?? null, via: "vesta_api", method, path, env: args.env, status, error },
      })
      .then(() => undefined, () => undefined);
  if (blocker) {
    await log(null, blocker);
    return { ok: false, status: null, error: blocker };
  }
  try {
    const res = await vestaFetch(
      path,
      {
        method,
        headers: { [VESTA_USER_HEADER]: user!.id, ...(args.body === undefined ? {} : { "Content-Type": "application/json" }) },
        body: args.body === undefined ? undefined : JSON.stringify(args.body),
        signal: AbortSignal.timeout(15_000),
      },
      args.env,
    );
    const text = await res.text();
    let data: unknown = text;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      /* not JSON */
    }
    await log(res.status, res.ok ? null : text.slice(0, 300));
    return res.ok ? { ok: true, status: res.status, data } : { ok: false, status: res.status, error: `Vesta answered ${res.status}` };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    await log(null, error);
    return { ok: false, status: null, error };
  }
}
