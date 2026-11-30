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

**What comes next:** doing the Vesta steps themselves through the Vesta API at the autonomy you set, one bot at a time, in the order above.

## How follow-ups work

- Borrower asks ride in the borrower's **one daily update** (at most 3 a day), which a person approves in the Inbox. When it's sent, each ask counts as a follow-up on its task.
- Agents, spouses, donors and landlords are followed up by the task's owner. Use **Log a follow-up sent** on the task.
- After the set number of follow-ups, or when a hard gate is at risk, the task moves to the MLO's queue.
- State tasks never go to borrowers until compliance (Sentinel) reviews them. No rates, APRs, fee amounts or guaranteed dates appear in any ask.
