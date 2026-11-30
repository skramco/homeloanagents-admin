-- Who did a task's work, and how, kept apart from who signed it off (Mark, 2026-11-30).
-- A bot may do the work of a task that needs a person, through the Vesta API or UI, but the task
-- isn't done until the right person signs off (human_signoffs). When a bot works through the
-- Vesta API it acts as a Vesta user (x-userId header); Vesta shows only that user, so the bot
-- and the user it acted as are recorded here and in loan_task_events.
-- Only adds columns and a new table: nothing is dropped or changed.

alter table public.loan_tasks add column if not exists completed_by_kind text check (completed_by_kind in ('person','bot','vesta'));
alter table public.loan_tasks add column if not exists completed_via text check (completed_via in ('vesta_api','vesta_ui','outside_vesta','vesta_data'));
alter table public.loan_tasks add column if not exists acting_vesta_user text;

alter table public.task_bots add column if not exists vesta_user_id text;
alter table public.task_bots add column if not exists vesta_user_name text;

-- Bot plans: before a bot changes anything in Vesta it writes a plan (what it will do: each
-- Vesta call with its values, and as which Vesta user). A person reviews it and clicks OK; only
-- then does the bot run it. The approved plan is kept next to what actually happened.
create table if not exists public.bot_plans (
  id uuid primary key default gen_random_uuid(),
  loan_ref text not null,
  vesta_env text not null default 'beta' check (vesta_env in ('beta','prod')),
  template_id text not null,
  bot text not null,
  acting_vesta_user text,          -- the Vesta user the bot will act as (x-userId)
  acting_vesta_user_name text,
  summary text not null,           -- plain-language description of what the bot will do
  steps jsonb not null,            -- [{ method, path, body, why }]
  completes_task boolean not null default false,
  status text not null default 'proposed' check (status in ('proposed','running','done','failed','rejected','expired')),
  proposed_by text not null,       -- 'bot:<id>', or the person who asked for the plan
  proposed_at timestamptz not null default now(),
  decided_by text,                 -- who approved or rejected it
  decided_at timestamptz,
  reject_reason text,
  results jsonb,                   -- what each step actually did
  finished_at timestamptz
);
create unique index if not exists bot_plans_one_open on public.bot_plans (loan_ref, template_id) where status in ('proposed','running');
create index if not exists bot_plans_status_idx on public.bot_plans (status, proposed_at desc);
alter table public.bot_plans enable row level security;
