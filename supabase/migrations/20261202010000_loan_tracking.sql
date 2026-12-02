-- How long things have sat: when each HLA loan entered its Vesta stage, who owns it, and
-- when each task got its current status. Also keeps the latest pipeline row per loan so
-- pages can read the pipeline from Supabase instead of calling Vesta on every visit.
-- Access: service role only (RLS enabled, no policies), same as hla_loans.

alter table public.hla_loans add column if not exists vesta_stage text;
alter table public.hla_loans add column if not exists stage_entered_at timestamptz;
-- true when we first saw the loan already in this stage, so the real entry date is earlier.
alter table public.hla_loans add column if not exists stage_entered_estimated boolean not null default false;
alter table public.hla_loans add column if not exists owner text;
alter table public.hla_loans add column if not exists owner_set_by text;
alter table public.hla_loans add column if not exists owner_set_at timestamptz;
-- The loan as the admin last read it from the HLA pipeline view (lib/types.ts Loan).
alter table public.hla_loans add column if not exists snapshot jsonb;
alter table public.hla_loans add column if not exists snapshot_at timestamptz;

-- One row per stage a loan has been in, so reports can show days per stage.
create table if not exists public.loan_stage_history (
  id bigint generated always as identity primary key,
  vesta_env text not null default 'beta' check (vesta_env in ('beta','prod')),
  vesta_loan_id text not null,
  stage text not null,
  entered_at timestamptz not null default now(),
  estimated boolean not null default false,
  left_at timestamptz
);
create index if not exists loan_stage_history_loan_idx on public.loan_stage_history (vesta_env, vesta_loan_id, entered_at desc);
create index if not exists loan_stage_history_open_idx on public.loan_stage_history (vesta_env, stage) where left_at is null;
alter table public.loan_stage_history enable row level security;

-- When the task got the status it has now.
alter table public.loan_tasks add column if not exists status_since timestamptz;
update public.loan_tasks set status_since = updated_at where status_since is null;

comment on table public.loan_stage_history is
  'HLA Loan Manager: each Vesta stage an HLA loan entered and left, recorded by the 15-minute pipeline sync.';
