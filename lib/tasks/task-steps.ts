/**
 * "Steps to complete" for every task on the loan task map (Mark, 2026-12-16: "With every task, I
 * should have a Steps to complete"). Browser-safe.
 *
 * Each list says what a person does, where (in Vesta or on this page), and what counts as done.
 * Where the task has its own button on the loan page (task-kinds.ts), the steps name it. Tasks with
 * no button of their own end with the same last step: Done writes a note on the Vesta loan.
 *
 * State document tasks (XX-DOC, XX-CP, XX-DRY) share a pattern and are built below.
 */

import { TASK_ACTIONS } from "./task-kinds";
import { ROLE_LABEL, TEMPLATE_BY_ID } from "./map";
import { OUTSIDE_ROLES, ROLE_PEOPLE } from "./people";

const S: Record<string, string[]> = {
  // ── Setup ──
  "SU-01": [
    "Check the 6 TRID items are in Vesta: borrower name, income, SSN, property address, estimated value, loan amount.",
    "If any are missing, click Fill in and add them. They save straight to the Vesta loan.",
    "Vesta sets the application date (TRID trigger date) once all 6 are in. This task closes from that date.",
  ],
  "SU-02": [
    "Check the loan is in Vesta with a loan number and shows in the HLA pipeline.",
    "Open the loan here once so its task list is saved.",
  ],
  "SU-03": [
    "Look up the MLO (Mark, NMLS 1192984) on NMLS Consumer Access and confirm an active license in the property state.",
    "Confirm the MLO and company NMLS IDs are on the Vesta loan.",
  ],
  "SU-04": [
    "Ask the borrower to accept eConsent in their portal, or get verbal consent on a call.",
    "Click Record consent and pick how they consented. It saves to the borrower in Vesta.",
    "The task closes by itself when Vesta saves it. No electronic disclosures go out before this.",
  ],
  "SU-05": [
    "Open the borrower's demographic (HMDA) section in Vesta.",
    "Check each question is answered, or marked \"does not wish to provide\".",
    "If it's blank, ask the borrower to finish it in their portal.",
  ],
  "SU-06": [
    "Confirm the borrower authorized a credit pull (eConsent or a recorded verbal OK).",
    "Click Pull credit, pick Hard and the consent type. Vesta orders a tri-merge from Factual Data.",
    "The task closes by itself when the report comes back.",
  ],
  "SU-07": [
    "Click Fill in and check loan purpose, occupancy, property type, units and program.",
    "Fix anything wrong. It saves to Vesta, and the right tasks for this loan type switch on.",
  ],
  "SU-08": [
    "Check credit is pulled and income and assets are entered.",
    "Click Do it: Run DU. The result shows on the task when DU finishes.",
    "If this product doesn't use AUS, click Not needed for this product.",
  ],
  "SU-09": [
    "Click Run pricing to get Optimal Blue scenarios for the loan.",
    "Mark reviews them with the borrower and picks lock or float.",
    "Lock: request it in Vesta Pricing (Mark only). Float: click Done and note the float decision.",
  ],
  "SU-10": [
    "Ask the buyer's agent for the fully executed purchase contract with all addenda and counteroffers. The Agent bot drafts that email; send it from the email box on this task.",
    "Upload the contract to the Vesta loan's documents.",
    "Check every page is signed and dated by all buyers and sellers.",
  ],
  "SU-11": [
    "Open the purchase contract.",
    "Find acceptance date, EMD due date, inspection, appraisal and loan contingency dates, and closing date.",
    "Enter the closing date in Vesta and list the contingency dates in your note.",
  ],
  "SU-12": [
    "Get names, emails and phones for the buyer's agent, listing agent, escrow and title.",
    "Add each one under File contacts in Vesta (the title and escrow tasks have buttons for that).",
  ],
  "SU-13": [
    "Ask the borrower for the latest mortgage statement for every lien on the property (first, second, HELOC).",
    "Upload them to Vesta and check each lien is on the liabilities list with servicer and loan number.",
  ],
  "SU-14": [
    "Check the title report: borrower on title 6+ months by disbursement.",
    "Check the existing first lien is 12+ months old (note date to new note date).",
    "If either fails, tell Mark before going further.",
  ],
  "SU-15": [
    "Work out the cash back to the borrower from the fee sheet.",
    "Confirm it is no more than the lesser of 2% of the loan or $2,000, and any second lien paid is purchase-money.",
  ],
  "SU-16": [
    "Order the fraud and data verification report (identity, SSN, property, participants) from Vesta.",
    "Read the alerts and upload the report to the loan.",
  ],
  "SU-17": [
    "Run every party (borrowers, sellers, agents, settlement agent) against OFAC and the exclusionary lists.",
    "Save the results to the Vesta loan. Any hit goes to Compliance before anything else.",
  ],
  "SU-18": [
    "Ask the borrower to upload a photo of a government ID.",
    "Check the name and date of birth match the application and the ID isn't expired.",
  ],
  "SU-19": [
    "Read the AUS findings and loan type.",
    "Build the needs list from them (paystubs, W-2s, bank statements, etc.).",
    "The Concierge bot puts the asks in the borrower's daily update; approve it in the email box on this loan.",
  ],

  // ── Disclosures ──
  "DS-01": [
    "In Vesta Fees, enter the lender fees, title quote, recording fees, transfer taxes, prepaids and escrow.",
    "Use the state's title rate card where it is promulgated.",
    "Check the totals against the fee sheet before running compliance.",
  ],
  "DS-02": [
    "Fees must be in first (DS-01).",
    "Click Do it: Run compliance test.",
    "Read the report in Vesta. If it passes, click Done; if it fails, fix the fees and run it again.",
  ],
  "DS-03": [
    "Wait for the compliance test to pass (DS-02).",
    "Click Preview and send, build the DocMagic package and check it.",
    "Send it. Vesta records the Loan Estimate delivery and this task closes. The same package carries the Toolkit, counseling list, ECOA notice and SSPL.",
  ],
  "DS-04": [
    "The Written List of Service Providers goes out in the initial disclosure package (DS-03).",
    "After it's sent, click Do it: Check Vesta. The bot finds the delivery, notes it on the Vesta loan and closes the task.",
    "Mailed or handed over outside Vesta? Record the delivery in the box on this task.",
  ],
  "DS-05": [
    "Your Home Loan Toolkit goes out in the initial disclosure package (DS-03). Purchase loans only.",
    "After it's sent, click Do it: Check Vesta. The bot finds the delivery, notes it on the Vesta loan and closes the task.",
    "Mailed or handed over outside Vesta? Record the delivery in the box on this task.",
  ],
  "DS-06": [
    "The homeownership counseling list goes out in the initial disclosure package (DS-03).",
    "After it's sent, click Do it: Check Vesta. The bot finds the delivery, notes it on the Vesta loan and closes the task.",
    "Mailed or handed over outside Vesta? Record the delivery in the box on this task.",
  ],
  "DS-07": [
    "The ECOA notice of the right to a copy of valuations goes out in the initial disclosure package (DS-03).",
    "After it's sent, click Do it: Check Vesta. The bot finds the delivery, notes it on the Vesta loan and closes the task.",
    "Mailed or handed over outside Vesta? Record the delivery in the box on this task.",
  ],
  "DS-08": [
    "Check the state card under Loan facts for this state's required initial disclosures.",
    "Confirm each one is in the DocMagic initial package (DS-03) before it is sent.",
    "Click Ask the bot to check the sent package, or say in your note which state forms went out.",
  ],
  "DS-09": [
    "The privacy notice goes in the initial disclosure package (DS-03). The Affiliated Business disclosure is only needed if we refer the borrower to an affiliate.",
    "After it's sent, click Do it: Check Vesta. The bot finds the delivery and closes the task.",
    "No affiliate referred? Say so in your note when you click Done.",
  ],
  "DS-10": [
    "The 4506-C and borrower authorizations go out for signature in the initial package (DS-03).",
    "When the borrower has signed, click Do it: Check Vesta. The bot finds the signed form and closes the task.",
    "Signed on paper? Upload it to Vesta and record the delivery in the box on this task.",
  ],
  "DS-11": [
    "Ask the borrower to confirm they want to go ahead (intent to proceed), in the portal or on a call.",
    "eSigned in the package: Vesta records the date and this task closes. Verbal: click Done and note the date, time and who took it.",
  ],
  "DS-12": [
    "Take the Loan Estimate delivery date (Vesta shows it after DS-03).",
    "Count 7 specific business days (Sundays and federal holidays don't count), plus 3 if it was mailed.",
    "Check Vesta's earliest closing date matches, and put the date in your note.",
  ],
  "DS-13": [
    "Send the borrower the appraisal fee payment link (portal or Reggora).",
    "Check the payment cleared and the receipt is on the Vesta loan.",
    "Don't collect it before intent to proceed (DS-11).",
  ],
  "DS-14": [
    "After the rate lock, update the lock terms in Vesta.",
    "Build and send a revised Loan Estimate within 3 business days of the lock (DocMagic, from Vesta Disclosures).",
  ],
  "DS-15": [
    "Write down what changed (value, loan amount, program or borrower request) and the date we learned of it.",
    "Log it as a changed circumstance in Vesta and send the revised LE within 3 business days.",
  ],
  "DS-16": [
    "Check the date of the last revised LE.",
    "It must be received 4+ business days before closing, and never after a CD has gone out. If not, move the closing date or send a CD instead.",
  ],
  "DS-17": [
    "Decide with Mark: notice of incompleteness, counteroffer or adverse action.",
    "Build and send the notice from Vesta Disclosures within 30 days of the decision.",
    "Vesta records the delivery and the task closes.",
  ],

  // ── Processing ──
  "PR-01": [
    "Read the AUS findings and list each document condition.",
    "Check the 1003 against the documents (income, assets, liabilities, REO).",
    "Add any missing conditions in Vesta Conditions.",
  ],
  "PR-02": [
    "Click Add title company and pick the title company from Vesta's list.",
    "Order the title commitment (preliminary report) with them, by their portal or email.",
    "Click Done and put the title order number in the note.",
  ],
  "PR-03": [
    "Click Add escrow company and pick it from Vesta's list.",
    "Confirm with the agents that escrow is open and get the escrow number.",
    "Click Done and put the escrow number in the note.",
  ],
  "PR-04": [
    "Order the life-of-loan flood cert (Snap) from Vesta.",
    "Check the flood zone on the cert. Zone A or V means flood insurance (PR-22) and the flood notice (PR-23).",
    "Vesta records the cert date and this task closes.",
  ],
  "PR-05": [
    "Check the borrower paid the appraisal fee (DS-13) and gave intent to proceed.",
    "Order the appraisal through Reggora from Vesta Appraisal, or record the appraisal waiver if DU offered one.",
    "Vesta records the order date and this task closes.",
  ],
  "PR-06": [
    "Send the full purchase contract with all addenda to the appraiser through Reggora.",
    "Click Done and note when it was sent.",
  ],
  "PR-07": [
    "Get the inspection date from Reggora.",
    "Confirm access with the listing agent (purchase) or borrower (refi).",
    "Vesta records the scheduled date and this task closes.",
  ],
  "PR-08": [
    "Check whether the AUS or product needs tax transcripts.",
    "Submit the signed 4506-C to IVES and upload the transcripts to Vesta when back.",
    "Not required? Say so in your note.",
  ],
  "PR-09": [
    "Click Order income check and pick Truv or AccountChek (the borrower gets a link to connect payroll).",
    "Or collect 30 days of paystubs and 2 years of W-2s from the borrower.",
    "Click Done when the VOE or income documents are on the Vesta loan.",
  ],
  "PR-10": [
    "Work out qualifying income from the VOE and paystubs (base, plus 2-year average for bonus or overtime).",
    "Update the income in Vesta so DTI is right, and note how you worked it out.",
  ],
  "PR-11": [
    "Collect 2 years of personal and business tax returns, and a YTD P&L if the AUS asks.",
    "Complete Fannie Form 1084 cash flow analysis and upload it.",
  ],
  "PR-12": [
    "Click Order asset check and pick AccountChek or Truv (the borrower connects their bank).",
    "Or collect 2 months of statements for every account.",
    "Check funds to close plus reserves are covered, then click Done.",
  ],
  "PR-13": [
    "Look through the bank statements for deposits that aren't payroll and are large (over 50% of monthly income).",
    "Ask the borrower for the source and a letter of explanation for each.",
  ],
  "PR-14": [
    "Get the copy of the EMD check or wire, and the bank statement showing it cleared, or the escrow receipt.",
    "Upload them to Vesta.",
  ],
  "PR-15": [
    "Collect the signed gift letter.",
    "Get proof the donor had the funds and proof of the transfer (or that it goes to escrow).",
  ],
  "PR-16": [
    "Read the credit report for recent inquiries and derogatory items.",
    "Ask the borrower for letters of explanation. Order a rapid rescore if it would help the loan.",
  ],
  "PR-17": [
    "Check whether the AUS or program needs a rental history.",
    "Order a VOR from the landlord, or collect 12 months of cancelled checks or bank records.",
  ],
  "PR-18": [
    "Check the credit report shows 12 months of history on each mortgage.",
    "If not, order a VOM from the servicer.",
  ],
  "PR-19": [
    "For each other property, collect the mortgage statement, tax bill, insurance declarations and HOA statement.",
    "Update the REO schedule in Vesta.",
  ],
  "PR-20": [
    "Ask the borrower which insurer they picked. Click Add homeowners insurance agent and pick them.",
    "Get the binder: effective at closing, our mortgagee clause, premium shown.",
    "Upload it to Vesta.",
  ],
  "PR-21": [
    "Get the current declarations page from the borrower.",
    "Check coverage and renewal date, and ask the agent to change the mortgagee clause to us.",
  ],
  "PR-22": [
    "Only if the flood cert says the property is in a flood zone.",
    "Click Add flood insurance agent, then get the flood policy or binder with our mortgagee clause.",
  ],
  "PR-23": [
    "Only if the property is in a special flood hazard area.",
    "Send the Notice of Special Flood Hazards from Vesta Disclosures.",
    "Click Do it: Check Vesta. The bot finds the delivery and closes the task.",
  ],
  "PR-24": [
    "Order the HOA certificate from the HOA or management company.",
    "Check dues, contact and transfer fees, and upload it.",
  ],
  "PR-25": [
    "Order the condo questionnaire, master policy, HO-6 and budget.",
    "Review the project against Fannie B4-2 (or check it's already approved).",
  ],
  "PR-26": [
    "Order a payoff statement from each servicer, good past the projected funding date.",
    "Upload them to Vesta.",
  ],
  "PR-27": [
    "Only if a second lien stays on the property.",
    "Request the subordination from the second-lien holder now (2 to 4 weeks lead time) and track it.",
  ],
  "PR-28": [
    "Check whether title or the state requires a survey.",
    "Order it from the title company. Not required? Say so in your note.",
  ],
  "PR-29": [
    "List the contract contingency dates (from SU-11).",
    "Alert both agents a few days before each one. The Agent bot drafts those emails.",
  ],
  "PR-30": [
    "Add up the seller concessions from the contract.",
    "Confirm they're within the program limit for the LTV (for example 3% over 90% LTV on conventional).",
  ],
  "PR-31": [
    "Read the title commitment: vesting, legal description, liens, judgments, B-I requirements and B-II exceptions.",
    "List anything that must be cleared and send it to title.",
  ],
  "PR-32": [
    "Compare who is on title with who is on the loan.",
    "If someone has to be added or removed, ask title to prepare the quitclaim or grant deed.",
  ],
  "PR-33": [
    "Get the buyers' vesting instructions and send them to escrow.",
    "Check the sellers on the contract match the owner on title.",
  ],
  "PR-34": [
    "Only if the property is in a trust.",
    "Collect the certification of trust and check it meets agency rules; title approves it.",
  ],
  "PR-35": [
    "Only if someone signs by power of attorney.",
    "Get a copy of the POA and get title's written approval to use it.",
  ],
  "PR-36": [
    "Get the closing protection letter from the title underwriter.",
    "Get the settlement agent's wire instructions and verify them by phone at a number you looked up yourself.",
  ],
  "PR-37": [
    "Compare the title and settlement fees on the title quote with the LE.",
    "Check each fee is within its tolerance bucket (0%, 10% or unlimited). Flag anything over.",
  ],
  "PR-38": [
    "Get the tax certificate from title.",
    "Check taxes are current and any delinquent taxes, liens and judgments are set to be paid at closing.",
  ],
  "PR-39": [
    "List the debts the borrower is paying off with the cash-out.",
    "Order a payoff from each creditor and send the list to escrow.",
  ],
  "PR-40": [
    "Run DU again with the verified income, assets and credit.",
    "Check every condition has its document, then submit the file to underwriting in Vesta.",
    "Vesta records the submitted date and this task closes.",
  ],

  // ── Underwriting ──
  "UW-01": ["Underwriter reviews credit, capacity, collateral and capital against the AUS findings.", "Underwriter records the review in Vesta."],
  "UW-02": ["Underwriter documents the Ability-to-Repay factors and the QM status (safe harbor or rebuttable).", "Save the ATR/QM record to the Vesta loan."],
  "UW-03": ["Open the fraud report and work through each alert.", "Clear each one with a document or a note, and upload the cleared report."],
  "UW-04": ["Underwriter makes the decision in Vesta (a bot never does).", "Prior-to-docs and prior-to-funding conditions are added in Vesta. This task closes from the decision date."],
  "UW-05": [
    "When the appraisal arrives from Reggora, submit it to UCDP.",
    "Read the SSR and CU messages and save the SSR to Vesta.",
    "Vesta records the received date and this task closes.",
  ],
  "UW-06": ["Underwriter reviews comps, condition and value against the price.", "If value is low, ask for a reconsideration of value with better comps."],
  "UW-07": [
    "Send the appraisal copy to the borrower from Vesta (at least 3 business days before closing).",
    "Click Do it: Check Vesta. The bot finds the delivery and closes the task.",
  ],
  "UW-08": ["Check whether the loan is a higher-priced mortgage (HPML) from the compliance report.", "If yes: set up escrows, and order a second appraisal for a flipped property."],
  "UW-09": ["Mark works out the fix with the borrower: amend the price, bring more cash, lower the loan, add MI or cut cash-out.", "Record the plan in your note."],
  "UW-10": ["Work out LTV and CLTV from the appraised value.", "Check they're within the max (Fannie 80% for 1-unit primary cash-out) and reserves are covered if DTI is over 45%."],
  "UW-11": [
    "Only when LTV is over 80%.",
    "Click Get MI quotes (Enact), pick the quote, and order the certificate.",
    "Click Done when the MI certificate is on the Vesta loan.",
  ],
  "UW-12": ["Compare price, concessions, closing date and seller names on the contract, appraisal and title.", "Fix any mismatch with an amendment or a corrected report."],

  // ── Conditions ──
  "CN-01": ["Open Conditions in Vesta after the approval.", "Give each condition an owner (borrower, processor, title) and a due date."],
  "CN-02": ["The Concierge bot puts outstanding borrower conditions in the daily update; approve it in the email box on this loan.", "Follow up every 24 to 48 hours until each one is in."],
  "CN-03": ["Ask the borrower for each letter of explanation the underwriter wants (credit, deposits, job gaps, addresses).", "Upload the signed letters to the conditions in Vesta."],
  "CN-04": ["Check which documents will be over 4 months old on the note date (paystubs, bank statements, credit).", "Ask the borrower for fresh copies."],
  "CN-05": ["If the appraisal was subject to repairs, order the 1004D completion cert from Reggora.", "If the appraisal will be over 4 months old at the note date, order the update."],
  "CN-06": ["Ask the agents for the signed amendment (price, date or repair credits). The Agent bot drafts that email.", "Upload it to Vesta and update the loan if the terms changed."],
  "CN-07": ["Work title's requirements list: statement of information, judgment payoffs, prior lien releases.", "Get the updated commitment showing them cleared."],
  "CN-08": ["Compare the lock expiration with the projected funding date.", "If it won't cover it, Mark requests an extension in Vesta Pricing."],
  "CN-09": ["Submit the cleared conditions to the underwriter in Vesta.", "Track turn time and chase if it's past the target."],
  "CN-10": ["Underwriter reviews and clears each prior-to-docs condition in Vesta."],
  "CN-11": ["Run DU with the final terms and figures.", "Check the findings still say approve/eligible and upload them."],

  // ── Closing ──
  "CT-01": ["Underwriter issues clear to close in Vesta once every prior-to-docs condition is cleared.", "Vesta records the date and this task closes."],
  "CT-02": ["Compare the 1003, AUS, appraisal, title, insurance and lock: same names, amounts, address and terms.", "Fix anything that doesn't match before the CD is built."],
  "CT-03": ["Click Do it: Run compliance test.", "Read the report in Vesta: APR, points and fees, tolerances, state high-cost. Click Done if it passes."],
  "CT-04": ["Get the settlement agent's fee figures.", "Balance title, recording, transfer taxes, prorations and payoffs against Vesta's fees until they match."],
  "CT-05": ["Ask the settlement agent for seller-paid fees, commissions and credits.", "Enter them in Vesta for the CD."],
  "CT-06": ["Ask each servicer for an updated payoff good through the funding date, with per diem.", "Send them to the settlement agent."],
  "CT-07": ["Build the Closing Disclosure in Vesta from the balanced fees.", "Check it against the last LE and the settlement agent's figures."],
  "CT-08": [
    "Send the CD from Vesta Disclosures so the borrower receives it 3+ business days before closing (6 if mailed).",
    "Click Do it: Check Vesta. The bot finds the delivery and closes the task.",
  ],
  "CT-09": ["Ask the borrower to open and acknowledge the CD in their portal.", "Vesta records the receipt date, which starts the 3-day clock."],
  "CT-10": ["After any CD change, check if the APR moved out of tolerance, the product changed, or a prepayment penalty was added.", "If so, send a corrected CD and restart the 3-day wait."],
  "CT-11": ["Call the employer within 10 business days of the note (self-employed: verify the business within 120 days).", "Write who you spoke to, their title and the date in your note."],
  "CT-12": ["Run the undisclosed debt monitoring report or a soft credit refresh before closing.", "Check for new debts and get explanations for any."],
  "CT-13": [
    "Check the final homeowners policy: premium, our mortgagee clause, effective on the closing date.",
    "If the property needs flood insurance, check that policy too. Upload both to Vesta.",
  ],
  "CT-14": ["Agree the signing date and place with the borrower and settlement agent.", "Book the notary, check remote online notary is allowed, and list everyone who must sign."],
  "CT-15": ["Confirm the closing date with both agents against the contract.", "The Agent bot drafts that email; send it from the email box on this task."],
  "CT-16": ["Send the borrower the cash-to-close amount and the verified wire instructions.", "Tell them to confirm by phone with the settlement agent at a number they look up themselves."],
  "CT-17": ["Build the initial escrow account disclosure from the escrow figures in Vesta.", "Check it matches the CD."],
  "CL-01": ["Draw the closing package from Vesta (DocMagic): note, security instrument, riders, final 1003, CD, IEADS, affidavits.", "Check it and send it to the settlement agent."],
  "CL-02": ["Primary residence refi only: include a Notice of Right to Cancel for each person with a rescission right.", "Check the dates on the notice."],
  "CL-03": ["Send the closing instructions to the settlement agent: requirements, title policy, disbursement conditions.", "Get their acknowledgment."],
  "CL-04": ["Include the first payment letter in the package: first payment date, amount, servicer.", "Check it matches the note and CD."],
  "CL-05": ["Borrowers sign with the notary. Everyone on title signs the security instrument.", "Settlement agent returns the signed package."],
  "CL-06": ["Check the occupancy affidavit, homeowner declaration and other affidavits are in the package and signed."],
  "CL-07": ["Confirm with the settlement agent that the buyer's funds arrived.", "Get the receipt and upload it."],
  "CL-08": ["Purchase: confirm the seller signed the deed.", "Settlement agent prepares it for recording."],
  "CL-09": ["Go page by page through the signed package: signatures, dates, initials, notary stamp, no missing pages.", "Send back anything that needs fixing before funding."],
  "CL-10": ["Count 3 business days after signing (Sundays and federal holidays excluded).", "Put the rescission end date in Vesta. Don't fund before it passes."],
  "CL-11": ["If the borrower cancels: stop funding right away.", "Return all fees and release the lien within 20 days."],

  // ── Funding ──
  "FN-01": ["Clear each prior-to-funding condition: signed docs, VVOE, payoffs, insurance, title date-down."],
  "FN-02": ["Purchase: fund at signing, or the next day where escrow practice needs it.", "Vesta records the funded date and this task closes."],
  "FN-03": ["Primary refi: fund the day after rescission ends. Second home or investment can fund at signing.", "Vesta records the funded date and this task closes."],
  "FN-04": ["Request the wire for the funding amount.", "A second, different person checks it against the verified wire instructions before it's released."],
  "FN-05": ["Confirm with the settlement agent that they disbursed: seller proceeds, payoffs, cash to borrower, fees.", "Get the disbursement ledger."],
  "FN-06": ["Confirm the settlement agent sent each payoff.", "Get confirmation each servicer received it."],
  "FN-07": ["Confirm each creditor listed on the CD was paid.", "Upload the payment confirmations."],
  "FN-08": ["Confirm the security instrument (and deed on a purchase) was recorded.", "Enter the recording info in Vesta. This task closes from the recording date."],
  "FN-09": ["If amounts changed after closing, send a corrected CD within 30 days.", "Refund any tolerance overage within 60 days."],

  // ── Post close ──
  "PC-01": ["Register the loan on MERS with the MIN.", "Vesta records the date and this task closes."],
  "PC-02": ["Ship the original note to the custodian or investor (or the eNote to the eRegistry).", "Note the tracking number."],
  "PC-03": ["Send the collateral docs to the warehouse bank.", "Reconcile the funding against the warehouse line."],
  "PC-04": ["Track the recorded mortgage, final title policy and MI certificate until each arrives.", "Upload each one to Vesta."],
  "PC-05": ["Compare the final title policy with the commitment and closing instructions.", "Ask title to correct anything that doesn't match."],
  "PC-06": ["Deliver the loan file and ULDD data to the investor.", "Clear the purchase suspense. Vesta records the shipment date."],
  "PC-07": ["Send the borrower the notice of servicing transfer (15 days before the transfer)."],
  "PC-08": ["Activate the MI policy and pay the first premium.", "Upload the activation."],
  "PC-09": ["Set up escrow with the servicer.", "Send the IEADS within 45 days if it wasn't given at closing."],
  "PC-10": ["Confirm the old lien release was recorded.", "Watch for the old escrow refund going to the borrower."],
  "PC-11": ["Enter the HMDA LAR data for the loan.", "Check it against the file."],
  "PC-12": ["If the loan is picked for the post-closing QC sample, review it.", "Record the finding."],
  "PC-13": ["Archive the file: CD 5 years, other Reg Z records 3 years."],
  "PC-14": ["Send the borrower the welcome handoff (servicer, first payment date).", "Check the first payment was made."],
};

// ── state tasks ──

const STATE_TASKS: Record<string, string[]> = {
  "AL-01": ["Work out the mortgage recording tax on the loan amount (and deed tax on a purchase).", "Put the figures in the LE and CD fees in Vesta."],
  "AL-02": ["Click Add closing agent and pick the attorney or title agent.", "Confirm where the title commitment comes from."],
  "AZ-01": ["Purchase: confirm the settlement agent has the Affidavit of Property Value to record with the deed."],
  "AZ-02": ["Send our escrow instructions to the escrow company.", "Get their acknowledgment."],
  "CA-01": ["The California Fair Lending Notice goes in the initial package (DS-03).", "Click Ask the bot to check the sent package, or note when it went out."],
  "CA-02": ["The credit score disclosure (Notice to Home Loan Applicant) goes out after credit is pulled, usually in the initial package.", "Click Ask the bot to check the sent package, or note when it went out."],
  "CA-03": ["Check the CFL license statement appears on the disclosures and loan documents."],
  "CA-04": ["If the loan was negotiated mainly in Spanish, Chinese, Tagalog, Vietnamese or Korean, give the borrower the translated terms summary."],
  "CA-05": ["Set interest to start no earlier than 1 day before recording.", "Check the per diem date on the CD."],
  "CA-06": ["Order the payoff demand on the day of intent to proceed (servicers have up to 21 days)."],
  "CA-07": ["Purchase: work out the county and city documentary transfer tax on the deed.", "Put it in the CD fees."],
  "CA-08": ["Confirm homeowners insurance can be bound early. Wildfire areas may need the FAIR Plan plus a difference-in-conditions policy."],
  "CO-01": ["Refinances: give the Colorado net tangible benefit disclosure and get it signed."],
  "CO-02": ["Track the title objection, loan objection and appraisal deadlines in the contract.", "Alert the agents before each one."],
  "CO-03": ["Confirm the settlement agent holds the buyer's and our funds before disbursing."],
  "CO-04": ["Purchase: work out the documentary fee on the deed and put it in the CD fees."],
  "FL-01": ["If the property is homestead, plan for the non-owner spouse to sign the mortgage."],
  "FL-02": ["Work out doc stamps on the note, intangible tax on the mortgage, and deed doc stamps on a purchase.", "Put them in the LE and CD fees."],
  "FL-03": ["For older homes, get the 4-point and wind mitigation inspections.", "Confirm the policy includes wind coverage."],
  "FL-04": ["Condo: confirm the milestone inspection and structural integrity reserve study status."],
  "FL-05": ["Purchase: order a survey so title can remove the survey exception."],
  "FL-06": ["Use Florida's promulgated title premium in the LE fees."],
  "IL-01": ["If the property is in Cook, Kane, Peoria or Will county, enter the loan in the APLD database."],
  "IL-02": ["If APLD says counseling is needed, the borrower completes it. Upload the certificate."],
  "IL-03": ["The closing agent submits APLD data and attaches the certificate of compliance or exemption to the mortgage."],
  "IL-04": ["Plan for the non-titled spouse to sign the mortgage to waive homestead."],
  "IL-05": ["Purchase: track the attorney review period (often 5 business days) until it ends."],
  "IL-06": ["Purchase: work out state, county and city transfer taxes and the MyDec declaration."],
  "IN-01": ["Add the SSN redaction affirmation and preparer statement to the documents to be recorded."],
  "IN-02": ["Purchase: confirm the Sales Disclosure Form goes with the deed."],
  "IN-03": ["Add the Title Insurance Enforcement Fund fee to the fees."],
  "KY-01": ["Add the prepared-by statement to the mortgage."],
  "KY-02": ["Purchase: work out the transfer tax on the deed."],
  "KY-03": ["Click Add closing agent and pick them.", "Confirm the attorney title opinion if one is used."],
  "MA-01": ["If the refi pays off a loan made in the last 60 months, complete the borrower's interest worksheet, dated by closing."],
  "MA-02": ["Engage our closing attorney. The attorney certifies title."],
  "MA-03": ["Purchase: track the smoke and CO certificate and the Title V septic inspection until both are in the file."],
  "MA-04": ["Purchase: put the deed excise stamps (seller) on the CD."],
  "MA-05": ["Offer the borrower the declaration of homestead to record at closing. Note what they chose."],
  "NV-01": ["Purchase: work out the real property transfer tax."],
  "NV-02": ["Document ability to repay under Nevada law (the same file as federal ATR)."],
  "NJ-01": ["Purchase: track the 3-business-day attorney review. Order the appraisal only after it ends."],
  "NJ-02": ["Run the NJ HOSA high-cost test (in the compliance report)."],
  "NJ-03": ["Purchase: confirm the seller's realty transfer fee and the graduated fee over $1M."],
  "NJ-04": ["Purchase: order a survey."],
  "NM-01": ["Refinances: document the reasonable tangible net benefit."],
  "NM-02": ["Use New Mexico's promulgated title premium in the LE fees."],
  "OR-01": ["Purchase in Washington County: work out the transfer tax."],
  "SD-01": ["Purchase: work out the transfer fee on the deed."],
  "SD-02": ["Order the abstract continuation if title needs it."],
  "TX-01": ["The Texas mortgage banker disclosure and complaint notice go in the initial package.", "Click Ask the bot to check the sent package, or note when it went out."],
  "TX-02": ["If this is a cash-out on a Texas homestead, set the product to a 50(a)(6) home equity loan in Vesta."],
  "TX-03": [
    "Send the 12-day home equity notice from Vesta.",
    "Click Do it: Check Vesta. The bot finds the delivery and closes the task.",
    "Earliest closing is the 12th day after the later of application and the notice.",
  ],
  "TX-04": ["Work out CLTV including every lien. It must be 80% or less."],
  "TX-05": ["Add up fees that count toward the 2% cap (appraisal, survey and base title premium don't count).", "Check they're 2% or less of the loan."],
  "TX-06": ["Confirm no other 50(a)(6) loan closed on the home in the last 12 months (title report)."],
  "TX-07": ["Send the final itemized fees at least 1 business day before closing."],
  "TX-08": ["Schedule the closing only at the lender's, an attorney's or the title company's office. No home or mail-away signings."],
  "TX-09": ["Include the fair market value acknowledgment. Owner and lender both sign it."],
  "TX-10": ["Check every owner and spouse signs the consent and lien."],
  "TX-11": ["Refi of a home equity loan to rate-and-term: send the 50(f)(2) notice 12 days before closing.", "Check 80% LTV and the other conditions."],
  "TX-12": ["Homestead rate-and-term: confirm no new money beyond closing costs and reserves. Otherwise it becomes 50(a)(6)."],
  "TX-13": ["Get the T-47 affidavit with the existing survey, or order a new survey."],
  "TX-14": ["Use Texas's promulgated title premium and endorsements in the LE fees."],
  "VA-01": ["Record and disburse within 2 business days of settlement."],
  "VA-02": ["Work out the recordation tax on the deed of trust (and deed on a purchase). Apply the same-lender refi credit if it fits."],
  "VA-03": ["Click Add closing agent and pick the settlement agent.", "Confirm they're registered with the Virginia Bureau of Insurance."],
  "WA-01": ["Purchase: confirm the real estate excise tax affidavit (seller)."],
  "WI-01": ["If the loan falls under the Wisconsin Consumer Act, give the nonapplicant spouse notice. Otherwise note the exemption."],
  "WI-02": ["Purchase: work out the transfer fee and file the eRETR."],
};

const STATE_NAME: Record<string, string> = {
  AL: "Alabama", AZ: "Arizona", CA: "California", CO: "Colorado", FL: "Florida", ID: "Idaho", IL: "Illinois", IN: "Indiana", KY: "Kentucky", MA: "Massachusetts",
  MO: "Missouri", NV: "Nevada", NJ: "New Jersey", NM: "New Mexico", OR: "Oregon", SD: "South Dakota", TX: "Texas", VA: "Virginia", WA: "Washington", WI: "Wisconsin",
};

function familySteps(id: string): string[] | null {
  const m = /^([A-Z]{2})-(DOC|CP|DRY)$/.exec(id);
  if (!m) return null;
  const st = STATE_NAME[m[1]] ?? m[1];
  if (m[2] === "DOC") return [`In the closing package (DocMagic), check the security instrument is the ${st} Fannie/Freddie uniform form with the right riders.`, "Where it's a deed of trust, check the trustee is named.", "Fix it before the package goes to the settlement agent."];
  if (m[2] === "CP") return [`${st} is a community or marital property state: at setup, ask if the borrower is married.`, "If the spouse isn't on the loan, plan for them to sign the security instrument (and anything title needs).", "Tell the settlement agent who signs."];
  return ["Dry funding: when the signed package comes back, review it before funding.", "Then wire to escrow for recording. Watch the lock and per diem until it funds."];
}

/** The last step for a task with no button of its own: how Done works. */
export const DONE_STEP = "Click Done and say what you did (Write it drafts the note). It's saved as a note on the Vesta loan and the task closes.";

/** Who signs off, when the task needs it: "Sign-off: MLO (Mark)...". */
export function signoffStep(id: string): string | null {
  const t = TEMPLATE_BY_ID.get(id);
  if (!t || t.human_required !== "required" || !t.human_role) return null;
  const roles = t.human_role.split("_or_").filter(Boolean);
  const who = roles.map((r) => `${ROLE_LABEL[r] ?? r}${OUTSIDE_ROLES.has(r) ? ` (recorded by ${(ROLE_PEOPLE[r] ?? []).join(" or ")})` : ROLE_PEOPLE[r]?.length ? ` (${ROLE_PEOPLE[r].join(" or ")})` : ""}`).join(" or ");
  if (id === "FN-04") return `Sign-off: two different people, ${who}. Each clicks Sign off on the task.`;
  return `Sign-off: ${who}. If that's you, Done signs off at the same time. Otherwise the task waits on them, with a Sign off button on the task.`;
}

/** Steps to complete this task, ending with how it gets marked done and who signs off. */
export function stepsFor(id: string): string[] {
  const base = S[id] ?? STATE_TASKS[id] ?? familySteps(id) ?? [];
  const a = TASK_ACTIONS[id];
  const sign = signoffStep(id);
  const steps = a?.selfCompletes ? base : base.length ? [...base, DONE_STEP] : [DONE_STEP];
  return sign ? [...steps, sign] : steps;
}

/** Ids with written steps, for the coverage test. */
export const STEP_IDS = [...Object.keys(S), ...Object.keys(STATE_TASKS)];
