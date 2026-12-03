-- Today's bot drafts for every active loan, built in the background (/api/cron/drafts every
-- 10 minutes) so the Inbox and Decisions read them instead of calling Vesta for each loan on
-- every page load. A loan with nothing to send today gets one row with task_type 'none'.
-- Also records how each message was reviewed: one by one, as a spot-check sample, or in a batch.
-- Access: service role only (RLS enabled, no policies).

create table if not exists public.draft_queue (
  id text primary key,
  vesta_env text not null default 'beta' check (vesta_env in ('beta','prod')),
  loan_ref text not null,
  day date not null,
  task_type text not null,
  draft jsonb,
  built_at timestamptz not null default now()
);
create index if not exists draft_queue_day_idx on public.draft_queue (vesta_env, day, loan_ref);
alter table public.draft_queue enable row level security;

alter table public.outbound_messages add column if not exists review_mode text check (review_mode in ('single','sample','batch'));
alter table public.outbound_messages add column if not exists reject_category text;

comment on table public.draft_queue is
  'HLA Loan Manager: today''s bot drafts per loan, built in the background. Rows older than a few days can be deleted.';
