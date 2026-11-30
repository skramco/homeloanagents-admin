/**
 * Archive and delete for voice-agent leads and inbox questions (public.archived_items).
 *
 * Archive is reversible and shows under the Archived filter. Delete hides an item for good,
 * but the source record is kept (call_leads row, or the email/text in the support inbox) for
 * record retention. Every action is logged in public.archive_log with who did it.
 */

import { getSupabaseAdmin } from "./supabase/admin";

export type ArchiveKind = "lead" | "question";
export type ArchiveState = "active" | "archived" | "deleted";
export type ArchiveAction = "archive" | "restore" | "delete";

export type ArchivedRow = {
  kind: ArchiveKind;
  item_id: string;
  state: ArchiveState;
  label: string | null;
  snapshot: Record<string, unknown> | null;
  updated_by: string;
  updated_at: string;
};

export type HiddenItems = {
  available: boolean;
  problem: string | null;
  /** item id → row, for every archived or deleted item of this kind. */
  rows: Map<string, ArchivedRow>;
};

export const STATE_FOR: Record<ArchiveAction, ArchiveState> = { archive: "archived", restore: "active", delete: "deleted" };
export const LOGGED_AS: Record<ArchiveAction, "archived" | "restored" | "deleted"> = { archive: "archived", restore: "restored", delete: "deleted" };

const configured = () => Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);

export function missingArchiveTable(err: { code?: string; message?: string } | null): boolean {
  return Boolean(err && (err.code === "42P01" || err.code === "PGRST205" || /archived_items|archive_log/.test(err.message ?? "")));
}

/** Which items of a kind are archived or deleted. Never throws: a missing table hides nothing. */
export async function loadHidden(kind: ArchiveKind): Promise<HiddenItems> {
  const rows = new Map<string, ArchivedRow>();
  if (!configured()) return { available: false, problem: "Supabase isn't set up for the admin app.", rows };
  try {
    const { data, error } = await getSupabaseAdmin()
      .from("archived_items")
      .select("kind, item_id, state, label, snapshot, updated_by, updated_at")
      .eq("kind", kind)
      .in("state", ["archived", "deleted"])
      .order("updated_at", { ascending: false })
      .limit(2000);
    if (error) {
      return { available: false, problem: missingArchiveTable(error) ? "The archived_items table hasn't been added to Supabase yet (migration 20261130020000_archived_items.sql)." : `Supabase: ${error.message}`, rows };
    }
    for (const r of (data ?? []) as ArchivedRow[]) rows.set(r.item_id, r);
    return { available: true, problem: null, rows };
  } catch (err) {
    return { available: false, problem: err instanceof Error ? err.message : String(err), rows };
  }
}

/** Only these move: archive and delete from active or archived; restore only from archived. */
export function allowedFrom(action: ArchiveAction, current: ArchiveState): boolean {
  if (current === "deleted") return false;
  if (action === "restore") return current === "archived";
  return current !== STATE_FOR[action];
}

export const archivedOnly = (h: HiddenItems) => Array.from(h.rows.values()).filter((r) => r.state === "archived");
