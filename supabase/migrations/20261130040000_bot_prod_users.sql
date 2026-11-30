-- Each bot's Vesta user for PROD, separate from BETA (user IDs differ between the two).
-- task_bots.vesta_user_id / vesta_user_name stay the BETA user. Only adds columns.
alter table public.task_bots add column if not exists vesta_prod_user_id text;
alter table public.task_bots add column if not exists vesta_prod_user_name text;
