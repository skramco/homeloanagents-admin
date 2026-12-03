/**
 * Which Vesta pipeline view the admin watches, per environment, and which environment the
 * background jobs (loan list sync, drafter, task sweep, morning digest) use. Webhooks keep using
 * VESTA_WEBHOOK_ENV, since that says which Vesta sends them.
 *
 * Order for each value: the Settings screen (Supabase task_settings, key "vesta_views"), then the
 * Netlify variable (VESTA_BETA_PIPELINE_VIEW_ID, VESTA_PROD_PIPELINE_VIEW_ID, the matching
 * *_SORT_COLUMN_ID, and VESTA_WEBHOOK_ENV), then the default in lib/vesta/config.ts.
 * Read at most once a minute per server, so a change reaches every job within about a minute.
 */

import { getSupabaseAdmin } from "../supabase/admin";
import { vestaConfig, type VestaConfig, type VestaEnv } from "./config";

export const VIEW_SETTINGS_KEY = "vesta_views";

export type ViewChoice = { pipelineViewId?: string; sortColumnId?: string };
export type VestaViewSettings = {
  beta?: ViewChoice;
  prod?: ViewChoice;
  backgroundEnv?: VestaEnv;
  updatedBy?: string;
  updatedAt?: string;
};

export type Source = "settings" | "netlify" | "default" | "none";

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isGuid = (s: string) => GUID.test(s.trim());

const configured = () => Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);

let cached: { at: number; value: VestaViewSettings; error: string | null } | null = null;
const TTL_MS = 60_000;

function clean(v: unknown): VestaViewSettings {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const choice = (x: unknown): ViewChoice => {
    const c = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
    const id = (k: string) => (typeof c[k] === "string" && isGuid(c[k] as string) ? (c[k] as string).trim() : undefined);
    return { pipelineViewId: id("pipelineViewId"), sortColumnId: id("sortColumnId") };
  };
  return {
    beta: choice(o.beta),
    prod: choice(o.prod),
    backgroundEnv: o.backgroundEnv === "prod" ? "prod" : o.backgroundEnv === "beta" ? "beta" : undefined,
    updatedBy: typeof o.updatedBy === "string" ? o.updatedBy : undefined,
    updatedAt: typeof o.updatedAt === "string" ? o.updatedAt : undefined,
  };
}

/** What's saved on the Settings screen. Empty when nothing is saved or Supabase can't be read. */
export async function loadViewSettings(): Promise<{ value: VestaViewSettings; error: string | null }> {
  if (!configured()) return { value: {}, error: "Supabase isn't set up for the admin app." };
  if (cached && Date.now() - cached.at < TTL_MS) return cached;
  const r = await getSupabaseAdmin().from("task_settings").select("value").eq("key", VIEW_SETTINGS_KEY).maybeSingle();
  // On a read error, keep using the last good answer if there is one, so a blip doesn't flip views.
  if (r.error && cached) return { value: cached.value, error: r.error.message };
  cached = { at: Date.now(), value: r.error ? {} : clean(r.data?.value), error: r.error ? r.error.message : null };
  return cached;
}

export async function saveViewSettings(v: VestaViewSettings, by: string): Promise<string | null> {
  if (!configured()) return "Supabase isn't set up for the admin app.";
  const value = { ...clean(v), updatedBy: by, updatedAt: new Date().toISOString() };
  const r = await getSupabaseAdmin().from("task_settings").upsert({ key: VIEW_SETTINGS_KEY, value, updated_by: by, updated_at: value.updatedAt });
  if (r.error) return r.error.message;
  cached = { at: Date.now(), value, error: null };
  return null;
}

/** Vesta config for an environment, with the pipeline view from Settings when one is saved. */
export async function resolvedVestaConfig(env: VestaEnv, override?: ViewChoice): Promise<VestaConfig> {
  const base = vestaConfig(env);
  const saved = override ? null : (await loadViewSettings()).value[env];
  const view = override?.pipelineViewId?.trim() || saved?.pipelineViewId || base.pipelineViewId;
  // A sort column belongs to its view: when Settings names a view, use only its own sort column.
  const sort = override
    ? override.sortColumnId?.trim() || null
    : saved?.pipelineViewId
      ? saved.sortColumnId || null
      : base.sortColumnId;
  return { ...base, pipelineViewId: view || null, sortColumnId: sort };
}

/** The environment the background jobs use (not webhooks: they follow VESTA_WEBHOOK_ENV). */
export async function backgroundVestaEnv(): Promise<VestaEnv> {
  const saved = (await loadViewSettings()).value.backgroundEnv;
  if (saved) return saved;
  return process.env.VESTA_WEBHOOK_ENV === "prod" ? "prod" : "beta";
}

/** Where each value comes from, for the Settings screen. Never includes tokens or endpoints. */
export async function viewSettingsStatus() {
  const { value, error } = await loadViewSettings();
  const one = async (env: VestaEnv) => {
    const P = env === "prod" ? "VESTA_PROD_" : "VESTA_BETA_";
    const fromEnv = process.env[`${P}PIPELINE_VIEW_ID`] || null;
    const resolved = await resolvedVestaConfig(env);
    const source: Source = value[env]?.pipelineViewId ? "settings" : fromEnv ? "netlify" : resolved.pipelineViewId ? "default" : "none";
    return {
      saved: { pipelineViewId: value[env]?.pipelineViewId ?? "", sortColumnId: value[env]?.sortColumnId ?? "" },
      fallbackViewId: fromEnv ?? vestaConfig(env).pipelineViewId ?? null,
      fallbackSource: (fromEnv ? "netlify" : vestaConfig(env).pipelineViewId ? "default" : "none") as Source,
      inUse: { pipelineViewId: resolved.pipelineViewId, sortColumnId: resolved.sortColumnId },
      source,
      configured: Boolean(resolved.baseUrl && resolved.token),
    };
  };
  const envVar = process.env.VESTA_WEBHOOK_ENV === "prod" ? "prod" : "beta";
  return {
    beta: await one("beta"),
    prod: await one("prod"),
    background: { inUse: await backgroundVestaEnv(), saved: value.backgroundEnv ?? null, fallback: envVar as VestaEnv },
    updatedBy: value.updatedBy ?? null,
    updatedAt: value.updatedAt ?? null,
    error,
  };
}
export type ViewSettingsStatus = Awaited<ReturnType<typeof viewSettingsStatus>>;
