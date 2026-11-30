-- Loan task tracking (LOAN_TASK_MAP_SPEC.md). Templates are seeded from lib/tasks/loan-task-map.json
-- by the admin (Task map page, "Load task map into Supabase") and re-seeded when schema_version changes,
-- without touching loan history. Per-loan rows hold only what people and bots recorded; due dates and
-- statuses are recomputed by the app (lib/tasks/engine.ts) and saved here for queues and reports.
-- Access: service role only (RLS enabled, no policies), like the other admin tables.

create table if not exists public.task_templates (
  id text not null,
  schema_version text not null,
  phase_order int not null,
  owner_bot text not null,
  states text[] not null,          -- '{ALL}' for baseline tasks
  loan_types text[] not null,
  hard_gate boolean not null,
  data jsonb not null,             -- the full template object
  seeded_at timestamptz not null default now(),
  primary key (id, schema_version)
);
create index if not exists task_templates_phase_idx on public.task_templates (schema_version, phase_order);
create index if not exists task_templates_bot_idx on public.task_templates (owner_bot);
create index if not exists task_templates_states_idx on public.task_templates using gin (states);
create index if not exists task_templates_types_idx on public.task_templates using gin (loan_types);

create table if not exists public.task_state_rules (
  code text not null,
  schema_version text not null,
  authority text not null check (authority in ('licensed','temporary_authority')),
  effective_date date,
  ta_expires_no_later_than date,
  data jsonb not null,             -- states[] entry plus state_deviations[] entry
  primary key (code, schema_version)
);

create table if not exists public.task_sources (
  id text primary key,
  title text not null,
  url text not null
);

-- The 15 bots, managed in the admin. Bots run inside the admin (Mark, 2026-11-30).
create table if not exists public.task_bots (
  id text primary key,
  name text not null,
  owns text,
  human_supervisor text,
  task_ids text[] not null default '{}',
  -- Management, edited on the Bots page.
  enabled boolean not null default false,
  autonomy text not null default 'draft' check (autonomy in ('off','draft','act_with_review','act')),
  sender_email text,
  notes text,
  updated_by text,
  updated_at timestamptz not null default now()
);

-- One row per loan: the facts the engine read, plus what people confirmed by hand.
create table if not exists public.loan_checklists (
  loan_ref text primary key,       -- e.g. v-<vesta loan id>
  vesta_env text not null default 'beta' check (vesta_env in ('beta','prod')),
  schema_version text not null,
  borrower_name text,
  facts jsonb not null default '{}'::jsonb,          -- from Vesta, as last read
  fact_overrides jsonb not null default '{}'::jsonb, -- set in the admin
  summary jsonb not null default '{}'::jsonb,        -- counts for the pipeline
  generated_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.loan_tasks (
  loan_ref text not null references public.loan_checklists (loan_ref) on delete restrict,
  template_id text not null,
  schema_version text not null,
  status text not null check (status in ('not_started','blocked','ready','in_progress','waiting_on_borrower','waiting_on_third_party','needs_human','done','waived','not_applicable')),
  -- A status a person or bot set (done, waived, not_applicable, in_progress, waiting_*, needs_human).
  manual_status text,
  owner_bot text not null,
  assigned_human text,
  window_start date,
  due_at timestamptz,
  due_basis text,
  hard_gate boolean not null default false,
  late boolean not null default false,
  completed_at timestamptz,
  completed_by text,               -- bot id, 'Vesta' or a person
  evidence_ref text,
  human_signoffs jsonb not null default '[]'::jsonb,
  human_signoff_by text,
  human_signoff_at timestamptz,
  waived_reason text,
  waived_by text,
  na_reason text,
  na_by text,
  reopened_reason text,
  nudge_count int not null default 0,
  last_nudge_at timestamptz,
  next_nudge_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (loan_ref, template_id)
);
create index if not exists loan_tasks_open_idx on public.loan_tasks (status, due_at) where status not in ('done','waived','not_applicable');
create index if not exists loan_tasks_bot_idx on public.loan_tasks (owner_bot, status);

-- Append-only audit log of every status change, recompute, nudge and sign-off.
create table if not exists public.loan_task_events (
  id bigint generated always as identity primary key,
  loan_ref text not null,
  template_id text,
  kind text not null,              -- status, recompute, nudge, signoff, waive, not_applicable, fact, reopen, seed
  actor text not null,             -- person, bot id, 'system'
  detail jsonb not null default '{}'::jsonb,
  at timestamptz not null default now()
);
create index if not exists loan_task_events_loan_idx on public.loan_task_events (loan_ref, at desc);

create or replace function public.loan_task_events_append_only() returns trigger
language plpgsql as $$
begin
  raise exception 'loan_task_events is append-only';
end;
$$;
drop trigger if exists loan_task_events_no_update on public.loan_task_events;
create trigger loan_task_events_no_update before update or delete on public.loan_task_events
  for each row execute function public.loan_task_events_append_only();

-- Admin settings for the engine: open days, nudge cadence, escalation, holiday rule.
create table if not exists public.task_settings (
  key text primary key,
  value jsonb not null,
  updated_by text,
  updated_at timestamptz not null default now()
);

alter table public.task_templates enable row level security;
alter table public.task_state_rules enable row level security;
alter table public.task_sources enable row level security;
alter table public.task_bots enable row level security;
alter table public.loan_checklists enable row level security;
alter table public.loan_tasks enable row level security;
alter table public.loan_task_events enable row level security;
alter table public.task_settings enable row level security;
