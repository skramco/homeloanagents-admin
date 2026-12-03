-- Saved copy of each active HLA loan's full Vesta record and objective conditions, so the
-- draft builder, task sweep and pages read Supabase instead of calling Vesta. The pipeline sync
-- refetches a loan only when Vesta says it changed (the pipeline view's "Last updated any"
-- date or a webhook event), or when the copy is old. The loan page refreshes it too.
-- Access: service role only (RLS enabled, no policies), same as hla_loans.

create table if not exists public.vesta_loan_cache (
  vesta_env text not null default 'beta' check (vesta_env in ('beta','prod')),
  vesta_loan_id text not null,
  loan jsonb,
  conditions jsonb,
  -- The pipeline view's last-updated date for the loan when it was fetched.
  vesta_updated_at timestamptz,
  fetched_at timestamptz not null default now(),
  primary key (vesta_env, vesta_loan_id)
);
alter table public.vesta_loan_cache enable row level security;

comment on table public.vesta_loan_cache is
  'HLA Loan Manager: full Vesta loan and conditions per active HLA loan, refreshed when the loan changes.';
