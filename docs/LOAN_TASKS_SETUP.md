# Loan tasks and bots: setup checklist

The admin tracks every task in the HomeLoanAgents task map (`lib/tasks/loan-task-map.json`, 255 tasks) on every loan, and manages the 15 loan bots. The bots run inside the admin on Grok, and the work happens in Vesta.

## One-time setup, in this order

1. **Run the migration.** In the Supabase SQL editor, run `supabase/migrations/20261130010000_loan_tasks.sql`. Until you do, every page still shows the checklists computed live, but nothing is saved: no sign-offs, waivers, follow-up counts or history.
2. **Load the task map.** Go to Tasks, then Task map and settings, and press **Load the task map into Supabase**. This copies the templates, states, sources and the 15 bots. Run it again whenever the JSON's `schema_version` changes. Loan history isn't touched.
3. **Check the settings** on the same page (Mark only): open days (default Monday to Friday), hours between follow-ups (default 24), follow-ups before a task goes to the MLO (default 3), the hard-gate at-risk window (default 2 business days), and the weekend-holiday rule. The default uses the safer of the actual and observed date until compliance confirms the rule (spec caveat 6).
4. **Turn on the hourly sweep.** It is already scheduled (`netlify/functions/task-sweep.mts`, 7 minutes past each hour) and uses the existing `CRON_SECRET`. Nothing else is needed. It reads each active loan from Vesta once, then recomputes and saves its checklist.
5. **Optional: a link from each loan to Vesta.** Set `VESTA_BETA_APP_URL` (and `VESTA_PROD_APP_URL`) to Vesta's web address, for example `https://uff.beta.vesta.com`, and each loan's Tasks tab gets an "Open in Vesta" link.

## Setting up each bot

You don't create bots anywhere else. All 15 appear on the **Bots** page, switched off. For each one:

1. **Pick its supervisor.** Each bot already names one from the task map, for example Credit is supervised by the underwriter. Make sure that person knows the bot's queue is theirs: Tasks, then By bot.
2. **Choose its autonomy:**
   - *Draft only*: the bot prepares the work and a person finishes it. Start every bot here.
   - *Act, a person spot-checks*: the bot does the work and people review exceptions and samples.
   - *Act on its own*: only for tasks that need no human sign-off. Lock & Pricing can never act on its own.
3. **Optional: give it a sender address for vendors**, such as `title@homeloanagents.com`. Create it first as an alias or group in Google Workspace (no extra license), so replies reach the team. Borrowers keep getting one daily email from the usual address, not mail from 15 bots.
4. **Switch it on.**

Suggested order (most volume, least risk first): Borrower Concierge, Conditions, Title & Escrow, Appraisal, Property & Insurance, Intake/Setup, Disclosure, Income, Asset, Credit, Closing, Funding, Post-Close, Compliance/QC. Lock & Pricing always stays with Mark.

**What a switched-on bot does today** (`lib/tasks/runner.ts`): its borrower follow-ups that are due go into that borrower's daily update (at most 3 asks a day), and its real estate agent follow-ups go into one email per agent per loan per day (contract, party contacts, contract amendments, closing date check). The agent's address comes from the loan's file contacts in Vesta. Every one is a draft in Inbox, To send: a person approves it, can press Write with Grok to polish it, and once it's sent the tasks count as followed up. A bot stops drafting after the follow-up limit, and the task goes to a person. A bot that's off drafts nothing. State tasks and other outside parties (spouse, gift donor, landlord) stay with a person.

**Who did it, and who signed off.** Every task records who did the work (a person, a bot, or Vesta's own data) and how (through the Vesta API, in the Vesta UI, or outside Vesta), apart from who signed it off. A bot can do the work of a task that needs a person, but the task stays "needs a person" until the right person signs off. Underwriting decisions and rate locks or extensions are never made by a bot.

**Bots that act in Vesta: plan, OK, do.** Set a bot to *Act after a person OKs its plan* and give it a Vesta user (ID and name) on the Bots page, one for BETA and one for PROD (their user IDs differ; only Mark sets the PROD one, and a bot without a PROD user never acts on PROD). The bot then writes a plan for each task it can do: which Vesta calls, with which values, as which Vesta user. Plans appear in Inbox, Bot plans (the hourly sweep writes them, or press "Have the bot plan it" on a task). Mark, Lorinn or a person in the task's role clicks **OK, do it** (PROD: Mark only), and the bot runs the plan with the `x-userId` header. The plan, who approved it, and what each call returned are kept side by side, and every call is in the loan's task log as "bot X, acting as Vesta user Y". Plans expire after a day. Today the bots can plan the two compliance tests (DS-02 and CT-03); a person marks those done after reading the report.

**Setup for this part:** run `supabase/migrations/20261130020000_task_completion.sql` in the Supabase SQL Editor (it only adds columns and a table), then `supabase/migrations/20261130040000_bot_prod_users.sql` (PROD Vesta users).

**What comes next:** more plans, one bot at a time, in the order above.

## How follow-ups work

- Borrower asks ride in the borrower's **one daily update** (at most 3 a day), which a person approves in the Inbox. When it's sent, each ask counts as a follow-up on its task.
- Agents, spouses, donors and landlords are followed up by the task's owner. Use **Log a follow-up sent** on the task.
- After the set number of follow-ups, or when a hard gate is at risk, the task moves to the MLO's queue.
- State tasks never go to borrowers until compliance (Sentinel) reviews them. No rates, APRs, fee amounts or guaranteed dates appear in any ask.

## Days in stage, loan owners and targets (Dec 2026)

Run `supabase/migrations/20261202010000_loan_tracking.sql` in the Supabase SQL editor. It adds the
stage and owner columns to `hla_loans`, the `loan_stage_history` table and `loan_tasks.status_since`.
Until it runs, the Pipeline and Command center work but show "Days not tracked yet".

The first sync after the migration records each loan's current stage. Loans already in Underwriting,
Origination or Post Closing take their entry date from Vesta (submitted to UW, application date,
funded date); others count from the first sync and show "≥" until they move to their next stage.

Stage and status targets are on Tasks › Task map and settings (Mark or Lorinn).

## Draft queue, autonomy ladder, reports and digest (Dec 2 2026)

- Run `supabase/migrations/20261202020000_draft_queue.sql`. The `drafts-build` Netlify function (every 10 minutes) then drafts each active loan's daily update in the background, so Decisions and the Inbox read stored drafts instead of calling Vesta on page load.
- Autonomy ladder (Bots, Console): every message type and bot plan kind starts at one-by-one review. Once it has 20 reviews in 30 days, 95% right as written and a clean last 10, Mark can move it to batch review (spot-check a random sample, approve the rest). A wrong sample, a rejection or a failed plan steps it back automatically. There is no automatic rung (Mark, Dec 2 2026). Stored in `task_settings` key `ladder`; no migration needed.
- Reports page: days per stage, decision waits, work per day, bot accuracy, confused borrower replies.
- Daily digest at 7 AM Pacific (`daily-digest` Netlify function, runs 14:00 and 15:00 UTC; the app sends only in the 7 o'clock hour, once a day). Set `DIGEST_TO` to a comma-separated list of staff addresses to switch it on. Only addresses at `DIGEST_DOMAINS` (default `homeloanagents.com,skramco.com`) receive it. Uses `RESEND_API_KEY` and `RESEND_FROM`. Preview it at the bottom of Reports.
