/**
 * A person's own write to Vesta from the admin (the "work the loan" tab). The click is the OK.
 * Every call is logged to the append-only task log as "<person>, through the admin", whatever
 * happens, the same way bot calls are logged in lib/tasks/bot-vesta.ts.
 *
 * Calls go out as the admin's Vesta API user. Vesta's own history shows that user, so this log
 * is the record of which person made the change.
 */

import { getSupabaseAdmin } from "../supabase/admin";
import { vestaFetch, VESTA_PROD_ROLES, type VestaEnv } from "./config";

export type PersonCallResult = { ok: true; status: number; data: unknown } | { ok: false; status: number | null; error: string };

export async function vestaAsPerson(args: {
  person: string;
  env: VestaEnv;
  loanRef: string;
  templateId?: string | null;
  method: "POST" | "PUT" | "PATCH";
  path: string;
  body?: unknown;
  what: string;
  /** What goes in the log instead of the body, for sensitive values (an SSN is logged as its last 4). */
  logBody?: unknown;
  /** The borrower's secure link: Mark sent the link himself (a PROD send needs him), so the borrower may fill an empty item. */
  borrowerLink?: boolean;
}): Promise<PersonCallResult> {
  const log = (status: number | null, error: string | null) =>
    getSupabaseAdmin()
      .from("loan_task_events")
      .insert({
        loan_ref: args.loanRef,
        template_id: args.templateId ?? null,
        kind: "vesta_api",
        actor: args.person,
        detail: { via: "admin", what: args.what, method: args.method, path: args.path, env: args.env, status, error: error && args.logBody !== undefined ? error.replace(/\d{3}-?\d{2}-?\d{4}/g, "[SSN]") : error, body: args.logBody !== undefined ? args.logBody : args.body ?? null },
      })
      .then(() => undefined, () => undefined);
  if (args.env === "prod" && !args.borrowerLink && !VESTA_PROD_ROLES.includes(args.person)) {
    const error = "Only Mark can change PROD loans.";
    await log(null, error);
    return { ok: false, status: null, error };
  }
  try {
    const res = await vestaFetch(
      args.path,
      { method: args.method, headers: args.body === undefined ? {} : { "Content-Type": "application/json" }, body: args.body === undefined ? undefined : JSON.stringify(args.body), signal: AbortSignal.timeout(20_000) },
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
    return res.ok ? { ok: true, status: res.status, data } : { ok: false, status: res.status, error: vestaError(res.status, data) };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    await log(null, error);
    return { ok: false, status: null, error };
  }
}

/** Vesta's validation message in plain words, when it sends one. */
export function vestaError(status: number, data: unknown): string {
  const msgs: string[] = [];
  const walk = (v: unknown) => {
    if (typeof v === "string") return;
    if (Array.isArray(v)) return v.forEach(walk);
    if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      if (typeof o.errorMessage === "string") msgs.push(o.errorMessage);
      Object.values(o).forEach(walk);
    }
  };
  walk(data);
  if (msgs.length) return `Vesta said: ${Array.from(new Set(msgs)).slice(0, 3).join(" ")}`;
  if (typeof data === "string" && data.trim()) return `Vesta answered ${status}: ${data.trim().slice(0, 160)}`;
  return `Vesta answered ${status}.`;
}
