-- Archive (reversible) and delete (hidden for good) for voice-agent leads and inbox questions.
-- Nothing here removes the underlying record: a deleted lead stays in call_leads and a deleted
-- question stays in the support mailbox, so record-retention obligations are still met.
-- Every action is logged with who did it.
-- Access: service role only (RLS enabled, no policies), same as call_leads.

create table if not exists public.archived_items (
  kind text not null check (kind in ('lead','question')),
  -- call_leads.id for a lead; the inbox draft id (support-<message id>) for a question.
  item_id text not null,
  state text not null check (state in ('active','archived','deleted')),
  -- What the item was, so the Archived list can show it after it leaves the 7-day inbox window.
  label text,
  snapshot jsonb,
  updated_by text not null,
  updated_at timestamptz not null default now(),
  primary key (kind, item_id)
);

create index if not exists archived_items_state_idx on public.archived_items (kind, state, updated_at desc);

create table if not exists public.archive_log (
  id bigint generated always as identity primary key,
  kind text not null,
  item_id text not null,
  action text not null check (action in ('archived','restored','deleted')),
  label text,
  done_by text not null,
  done_at timestamptz not null default now()
);

create index if not exists archive_log_item_idx on public.archive_log (kind, item_id, done_at desc);

alter table public.archived_items enable row level security;
alter table public.archive_log enable row level security;

comment on table public.archived_items is
  'HLA Loan Manager: leads and inbox questions a person archived or deleted from view. Source records are kept.';
comment on table public.archive_log is
  'HLA Loan Manager: who archived, restored or deleted each lead or inbox question, and when.';
