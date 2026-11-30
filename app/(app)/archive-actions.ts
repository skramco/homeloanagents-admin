"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { SESSION_COOKIE, verifySessionValue } from "@/lib/session";
import { getSupabaseAdmin } from "@/lib/supabase/admin";
import { LOGGED_AS, STATE_FOR, allowedFrom, missingArchiveTable, type ArchiveAction, type ArchiveKind, type ArchiveState } from "@/lib/archive";

export type ArchiveItem = { id: string; label?: string | null; snapshot?: Record<string, unknown> | null };
export type ArchiveResult = { ok: true; changed: number; skipped: number } | { ok: false; error: string };

const KINDS: ArchiveKind[] = ["lead", "question"];
const ACTIONS: ArchiveAction[] = ["archive", "restore", "delete"];
const MAX = 200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const QUESTION = /^support-[\w.:@+-]{1,200}$/;

/**
 * Archives, restores or deletes leads or inbox questions, as the signed-in person.
 * Delete hides an item for good, but never removes the lead record or the email/text itself.
 * `confirmDelete` must be "delete": the screen asks the person to confirm first.
 */
export async function changeArchive(kind: ArchiveKind, action: ArchiveAction, items: ArchiveItem[], confirmDelete?: string): Promise<ArchiveResult> {
  const session = await verifySessionValue((await cookies()).get(SESSION_COOKIE)?.value);
  if (!session) return { ok: false, error: "Your session ended. Sign in again." };
  if (!KINDS.includes(kind) || !ACTIONS.includes(action)) return { ok: false, error: "Unknown action." };
  if (!Array.isArray(items) || items.length === 0) return { ok: false, error: "Nothing selected." };
  if (items.length > MAX) return { ok: false, error: `Select at most ${MAX} at a time.` };
  if (action === "delete" && confirmDelete !== "delete") return { ok: false, error: "Confirm the delete first." };
  const valid = kind === "lead" ? UUID : QUESTION;
  const clean = new Map<string, ArchiveItem>();
  for (const it of items) {
    if (!it || typeof it.id !== "string" || !valid.test(it.id)) return { ok: false, error: "One of the selected items isn't valid. Reload the page and try again." };
    clean.set(it.id, it);
  }
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return { ok: false, error: "Supabase isn't set up, so nothing can be archived yet." };

  const db = getSupabaseAdmin();
  const ids = Array.from(clean.keys());
  const current = await db.from("archived_items").select("item_id, state, label, snapshot").eq("kind", kind).in("item_id", ids);
  if (current.error) {
    return { ok: false, error: missingArchiveTable(current.error) ? "Archiving needs the archived_items table in Supabase. Run migration 20261130020000_archived_items.sql first." : `Couldn't check the items: ${current.error.message}` };
  }
  const existing = new Map((current.data ?? []).map((r) => [r.item_id as string, r as { state: ArchiveState; label: string | null; snapshot: Record<string, unknown> | null }]));
  const now = new Date().toISOString();
  const rows = [];
  for (const id of ids) {
    const prev = existing.get(id);
    if (!allowedFrom(action, prev?.state ?? "active")) continue;
    const it = clean.get(id)!;
    rows.push({
      kind,
      item_id: id,
      state: STATE_FOR[action],
      label: (typeof it.label === "string" ? it.label.slice(0, 300) : null) ?? prev?.label ?? null,
      snapshot: it.snapshot && typeof it.snapshot === "object" && JSON.stringify(it.snapshot).length <= 20000 ? it.snapshot : prev?.snapshot ?? null,
      updated_by: session.name,
      updated_at: now,
    });
  }
  if (rows.length) {
    const up = await db.from("archived_items").upsert(rows, { onConflict: "kind,item_id" });
    if (up.error) return { ok: false, error: `Couldn't save: ${up.error.message}` };
    const log = await db.from("archive_log").insert(rows.map((r) => ({ kind, item_id: r.item_id, action: LOGGED_AS[action], label: r.label, done_by: session.name, done_at: now })));
    if (log.error) console.warn(`archive_log not written: ${log.error.message}`);
  }
  revalidatePath(kind === "lead" ? "/leads" : "/inbox");
  return { ok: true, changed: rows.length, skipped: ids.length - rows.length };
}
