import { test } from "node:test";
import assert from "node:assert/strict";
import { federalHolidays, stepDays, isBusinessDay, DEFAULT_CALENDAR, businessDaysBetween, addMonths } from "../lib/tasks/calendar";
import { TASK_MAP, TEMPLATES, TEMPLATE_BY_ID, authorityLabel } from "../lib/tasks/map";
import { buildChecklist, blankRow, type TaskRow } from "../lib/tasks/engine";
import { emptyFacts, evaluateTrigger, type LoanFacts } from "../lib/tasks/facts";

const cal = DEFAULT_CALENDAR;
const actual = { ...cal, holidayRule: "actual" as const };

test("task map loads: 255 unique templates, every dependency resolves", () => {
  assert.equal(TEMPLATES.length, 255);
  assert.equal(new Set(TEMPLATES.map((t) => t.id)).size, 255);
  for (const t of TEMPLATES) for (const d of t.depends_on) assert.ok(TEMPLATE_BY_ID.has(d), `${t.id} -> ${d}`);
  assert.equal(TASK_MAP.bots.length, 15);
});

test("baseline counts per loan type match the spec", () => {
  const base = TEMPLATES.filter((t) => t.states === "ALL");
  assert.equal(base.filter((t) => t.loan_types.includes("purchase")).length, 132);
  assert.equal(base.filter((t) => t.loan_types.includes("rate_term")).length, 126);
  assert.equal(base.filter((t) => t.loan_types.includes("cash_out")).length, 127);
  for (const [st, n] of Object.entries(TASK_MAP.counts.state_tasks_by_state)) {
    assert.equal(TEMPLATES.filter((t) => t.states !== "ALL" && t.states.includes(st)).length, n, st);
  }
});

test("generated federal holidays match the task map for 2026 and 2027", () => {
  for (const y of ["2026", "2027"]) {
    const listed = (TASK_MAP.business_day_rules.federal_legal_public_holidays[y] as string[]).map((s) => s.slice(0, 10)).sort();
    assert.deepEqual(federalHolidays(Number(y)).map((h) => h.date).sort(), listed);
    const observed = (TASK_MAP.business_day_rules.federal_legal_public_holidays[y] as string[])
      .map((s) => /observed (\d{4}-\d{2}-\d{2})/.exec(s)?.[1] ?? s.slice(0, 10)).sort();
    assert.deepEqual(federalHolidays(Number(y)).map((h) => h.observed).sort(), observed);
  }
});

test("specific business days count Saturdays, skip Sundays and holidays", () => {
  assert.equal(isBusinessDay("2026-12-05", "business_specific", cal), true); // Saturday
  assert.equal(isBusinessDay("2026-12-06", "business_specific", cal), false); // Sunday
  assert.equal(isBusinessDay("2026-12-25", "business_specific", cal), false); // Christmas
  assert.equal(isBusinessDay("2026-12-05", "business_general", cal), false);
  // LE delivered Mon Dec 14 2026: 7 specific business days -> Tue 15..Mon 21 skipping Sun 20 = Tue Dec 22
  assert.equal(stepDays("2026-12-14", 7, "business_specific", actual), "2026-12-22");
  // Over Christmas: Wed Dec 23 + 3 specific: Thu 24, (Fri 25 holiday), Sat 26, (Sun), Mon 28
  assert.equal(stepDays("2026-12-23", 3, "business_specific", actual), "2026-12-28");
  // General: app Wed Nov 25 2026 + 3: (Thu 26 Thanksgiving) Fri 27, Mon 30, Tue Dec 1
  assert.equal(stepDays("2026-11-25", 3, "business_general", cal), "2026-12-01");
  // Backward: closing Thu Dec 31 2026 - 3 specific = Mon Dec 28 (Wed 30, Tue 29, Mon 28)
  assert.equal(stepDays("2026-12-31", -3, "business_specific", actual), "2026-12-28");
  assert.equal(businessDaysBetween("2026-11-25", "2026-12-01", "business_general", cal), 3);
});

test("weekend holidays: conservative rule picks the safer date", () => {
  // July 4 2026 is a Saturday, observed Friday July 3.
  // Deadline stepping forward from Thu Jul 2 by 1 specific day: actual reading -> Fri Jul 3; observed reading -> Sat Jul 4. Earliest wins.
  assert.equal(stepDays("2026-07-02", 1, "business_specific", cal, "deadline"), "2026-07-03");
  // Earliest-allowed: later wins.
  assert.equal(stepDays("2026-07-02", 1, "business_specific", cal, "earliest"), "2026-07-04");
});

test("mailbox rule: LE delivered without receipt is presumed received 3 specific business days later", () => {
  const f: LoanFacts = { ...emptyFacts(), loanType: "purchase", state: "CA", occupancy: "primary", dates: { application_date: "2026-12-01", le_delivered_at: "2026-12-03" } };
  const c = buildChecklist(f, [], undefined, new Date("2026-12-04T18:00:00Z"));
  const rec = c.keyDates.find((k) => k.key === "le_received");
  assert.equal(rec?.date, "2026-12-07"); // Fri 4, Sat 5, (Sun), Mon 7
  const earliest = c.keyDates.find((k) => k.key === "earliest_closing");
  assert.equal(earliest?.date, "2026-12-11"); // Dec 3 + 7 specific: 4,5,7,8,9,10,11
});

test("checklist: purchase in Arizona includes AZ tasks, blocks on dependencies, LE due date", () => {
  const f: LoanFacts = { ...emptyFacts(), loanType: "purchase", state: "AZ", occupancy: "primary", dates: { application_date: "2026-12-01" } };
  const c = buildChecklist(f, [], undefined, new Date("2026-12-01T18:00:00Z"));
  assert.ok(c.byId.has("AZ-DOC"));
  assert.ok(!c.byId.has("CA-DOC"));
  const ds03 = c.byId.get("DS-03")!;
  assert.equal(ds03.dueDate, "2026-12-04");
  assert.equal(ds03.status, "blocked"); // depends on DS-01, DS-02
  assert.equal(c.byId.get("SU-01")!.status, "done"); // application date in Vesta
  assert.equal(c.byId.get("CL-10")!.status, "not_applicable"); // no rescission on purchase
});

test("signoff required: lock done in Vesta still needs Mark", () => {
  const f: LoanFacts = { ...emptyFacts(), loanType: "rate_term", state: "TX", occupancy: "primary", dates: { application_date: "2026-12-01", lock_date: "2026-12-02" } };
  const c = buildChecklist(f, [], undefined, new Date("2026-12-03T18:00:00Z"));
  assert.equal(c.byId.get("SU-09")!.status, "needs_human");
  const row: TaskRow = { ...blankRow("SU-09"), signoffs: [{ by: "Mark", role: "mlo", at: "2026-12-03T18:00:00Z" }] };
  const c2 = buildChecklist(f, [row], undefined, new Date("2026-12-03T18:00:00Z"));
  assert.equal(c2.byId.get("SU-09")!.status, "done");
});

test("wire release needs two different people", () => {
  const f: LoanFacts = { ...emptyFacts(), loanType: "purchase", state: "CA", occupancy: "primary", dates: { application_date: "2026-12-01" } };
  const one: TaskRow = { ...blankRow("FN-04"), status: "done", completed_at: "2026-12-30T00:00:00Z", signoffs: [{ by: "Mark", role: "funder", at: "x" }] };
  assert.equal(buildChecklist(f, [one]).byId.get("FN-04")!.status, "needs_human");
  const two: TaskRow = { ...one, signoffs: [...one.signoffs, { by: "Processor 2", role: "funder", at: "y" }] };
  assert.equal(buildChecklist(f, [two]).byId.get("FN-04")!.status, "done");
});

test("triggers: Texas 50(a)(6) only on homestead cash-out; unknown facts ask to confirm", () => {
  const base: LoanFacts = { ...emptyFacts(), loanType: "cash_out", state: "TX", occupancy: "primary", dates: { application_date: "2026-12-01" } };
  assert.notEqual(buildChecklist(base).byId.get("TX-03")!.status, "not_applicable");
  const inv = buildChecklist({ ...base, occupancy: "investment" });
  assert.equal(inv.byId.get("TX-03")!.status, "not_applicable");
  assert.equal(evaluateTrigger("property_is_condo", base).value, null);
  assert.equal(evaluateTrigger("rescission_exercised", base).value, false);
  const c = buildChecklist(base);
  assert.ok(c.toConfirm.some((x) => x.fact === "property_is_condo"));
});

test("closing date move recomputes dates and reopens an expired VVOE", () => {
  const f: LoanFacts = { ...emptyFacts(), loanType: "purchase", state: "FL", occupancy: "primary", dates: { application_date: "2026-11-02", closing_date: "2026-12-04" }, projected: { closing_date: true } };
  const vvoe: TaskRow = { ...blankRow("CT-11"), status: "done", completed_at: "2026-11-25T18:00:00Z" };
  const before = buildChecklist(f, [vvoe], undefined, new Date("2026-11-26T18:00:00Z"));
  assert.equal(before.byId.get("CT-11")!.status, "done");
  const moved = { ...f, dates: { ...f.dates, closing_date: "2026-12-22" } };
  const after = buildChecklist(moved, [vvoe], undefined, new Date("2026-11-26T18:00:00Z"));
  assert.notEqual(after.byId.get("CT-11")!.status, "done");
  assert.ok(after.byId.get("CT-11")!.reopened);
  assert.notEqual(before.byId.get("CT-08")!.dueDate, after.byId.get("CT-08")!.dueDate);
  assert.equal(addMonths("2026-08-31", 4), "2026-12-31");
});

test("TA states are never called licensed", () => {
  for (const s of TASK_MAP.states.filter((x) => x.authority === "temporary_authority")) {
    assert.ok(!/licensed/i.test(authorityLabel(s.code)), s.code);
  }
  assert.equal(authorityLabel("CA"), "Licensed");
});

test("bot runner: agent follow-ups only from switched-on bots, one email per agent, stop at the limit", async () => {
  const { agentMessages, borrowerAsks, agentContacts } = await import("../lib/tasks/runner");
  const f: LoanFacts = { ...emptyFacts(), loanType: "purchase", state: "CA", occupancy: "primary", dates: { application_date: "2026-12-01", closing_date: "2026-12-30" } };
  const c = buildChecklist(f, [], undefined, new Date("2026-12-01T18:00:00Z"));
  assert.equal(c.byId.get("SU-10")!.status, "waiting_on_third_party");
  const vLoan = {
    primaryContacts: { buyerRealEstateAgent: "b2" },
    buyerRealEstateAgents: [{ id: "b1", firstName: "Old", emailAddress: "old@x.com" }, { id: "b2", firstName: "Dana", lastName: "Lee", emailAddress: "dana@x.com" }],
    sellerRealEstateAgents: [],
  };
  assert.equal(agentContacts(vLoan).buyer!.email, "dana@x.com");
  const off = new Map();
  assert.equal(agentMessages(c, vLoan, "Pat Doe", off, { maxNudges: 3 }).length, 0);
  assert.equal(borrowerAsks(c, off).length, 0);
  const on = new Map([["intake_setup", { enabled: true, autonomy: "draft" as const }]]);
  const msgs = agentMessages(c, vLoan, "Pat Doe", on, { maxNudges: 3 });
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].to, "dana@x.com");
  assert.deepEqual(msgs[0].taskIds, ["SU-10"]); // SU-12 waits on SU-10
  assert.match(msgs[0].body, /^Hi Dana,/);
  assert.doesNotMatch(msgs[0].body, /\brate|apr|fee|payment/i);
  // No listing agent and nothing due for them: no second email. Past the follow-up limit: none.
  const tried: TaskRow[] = ["SU-10"].map((id) => ({ ...blankRow(id), nudge_count: 3, last_nudge_at: "2026-11-29T00:00:00Z" }));
  assert.equal(agentMessages(buildChecklist(f, tried, undefined, new Date("2026-12-01T18:00:00Z")), vLoan, "Pat Doe", on, { maxNudges: 3 }).length, 0);
  // No agent email in Vesta: the draft says why instead.
  const none = agentMessages(c, {}, "Pat Doe", on, { maxNudges: 3 });
  assert.equal(none[0].to, null);
  assert.match(none[0].problem!, /file contacts/);
});

test("who did the work is kept apart from who signed off; bot plans and Vesta calls are guarded", async () => {
  const { botCallBlocker } = await import("../lib/tasks/bot-vesta");
  const { PROPOSERS, canApprove } = await import("../lib/tasks/plans");
  const { PLANNABLE_TASKS } = await import("../lib/tasks/vesta-actions");
  assert.deepEqual(Object.keys(PROPOSERS).sort(), [...PLANNABLE_TASKS].sort());

  // A bot finished UW-02 (needs the underwriter's sign-off) through the API as a Vesta user.
  const f: LoanFacts = { ...emptyFacts(), loanType: "purchase", state: "CA", occupancy: "primary", dates: { application_date: "2026-12-01" } };
  const row: TaskRow = { ...blankRow("UW-02"), status: "done", completed_at: "2026-12-10T18:00:00Z", completed_by: "Underwriting", completed_by_kind: "bot", completed_via: "vesta_api", acting_vesta_user: "Jane (6db9be88-0160-4a4b-8910-b0a14944f7ae)" };
  const x = buildChecklist(f, [row], undefined, new Date("2026-12-10T19:00:00Z")).byId.get("UW-02")!;
  assert.deepEqual(x.doneBy, { kind: "bot", who: "Underwriting", via: "vesta_api", actingAs: "Jane (6db9be88-0160-4a4b-8910-b0a14944f7ae)" });
  assert.equal(x.status, "needs_human"); // the bot's work doesn't replace the sign-off

  const bot = { enabled: true, autonomy: "act_with_review" as const, vesta_user_id: "6db9be88-0160-4a4b-8910-b0a14944f7ae", vesta_prod_user_id: null };
  assert.equal(botCallBlocker(bot, "PUT", "/loans/1/compliance/run", "beta"), null);
  assert.match(botCallBlocker(bot, "POST", "/loans/1/underwriter-decision/make-decision", "beta")!, /underwriter/);
  assert.match(botCallBlocker(bot, "POST", "/loans/1/pricing/request-rate-lock", "beta")!, /Mark/);
  assert.match(botCallBlocker({ ...bot, autonomy: "draft" }, "PUT", "/loans/1/compliance/run", "beta")!, /draft only/);
  assert.match(botCallBlocker({ ...bot, vesta_user_id: null }, "PUT", "/loans/1/compliance/run", "beta")!, /Vesta user/);

  assert.equal(canApprove("Mark", { template_id: "CT-03", vesta_env: "prod" }), true);
  assert.equal(canApprove("Lorinn", { template_id: "CT-03", vesta_env: "prod" }), false);
  assert.equal(canApprove("Processor 2", { template_id: "UW-02", vesta_env: "beta" }), true); // underwriter role
  assert.equal(canApprove("Processor 1", { template_id: "UW-02", vesta_env: "beta" }), false);
});

test("bots act as different Vesta users on BETA and PROD", async () => {
  const { botCallBlocker, vestaUserFor } = await import("../lib/tasks/bot-vesta");
  const bot = { enabled: true, autonomy: "act_with_review" as const, vesta_user_id: "6db9be88-0160-4a4b-8910-b0a14944f7ae", vesta_user_name: "Bot (beta)", vesta_prod_user_id: null, vesta_prod_user_name: null };
  assert.equal(vestaUserFor(bot, "beta")!.name, "Bot (beta)");
  assert.equal(vestaUserFor(bot, "prod"), null);
  assert.match(botCallBlocker(bot, "PUT", "/loans/1/compliance/run", "prod")!, /PROD Vesta user/);
  const both = { ...bot, vesta_prod_user_id: "0195d96c-2c76-7ca7-9cc8-455f328aa2c5", vesta_prod_user_name: "Bot (prod)" };
  assert.equal(vestaUserFor(both, "prod")!.id, "0195d96c-2c76-7ca7-9cc8-455f328aa2c5");
  assert.equal(botCallBlocker(both, "PUT", "/loans/1/compliance/run", "prod"), null);
});

test("loan facts Vesta already answers aren't asked; questions say what a yes adds", async () => {
  const { factsFromVestaLoan } = await import("../lib/tasks/facts");
  const vLoan = {
    loanPurpose: "Purchase",
    subjectProperty: { address: { stateCode: "IL", county: "Cook County" }, propertyType: "Condominium", specialFloodHazardAreaIndicator: false, intendedUsageType: "PrimaryResidence" },
    loanApplicationDate: "2026-12-01",
    loanToValueRatio: 95,
    incomes: [{ incomeType: "Employment" }],
    assets: [{ assetType: "GiftOfCash" }],
    borrowers: [{ firstName: "Pat", usingPowerOfAttorneyIndicator: false }],
  };
  const f = factsFromVestaLoan(vLoan);
  assert.equal(f.flags.property_in_cook_kane_peoria_will, true);
  assert.equal(f.flags.property_is_condo, true);
  assert.equal(f.flags.property_has_hoa, true);
  assert.equal(f.flags.ltv_over_80, true);
  assert.equal(f.flags.borrower_self_employed, false);
  assert.equal(f.flags.gift_funds_used, true);
  assert.equal(f.flags.power_of_attorney_used, false);
  const c = buildChecklist(f, [], undefined, new Date("2026-12-02T18:00:00Z"));
  assert.ok(!c.toConfirm.some((q) => q.fact === "property_in_cook_kane_peoria_will"));
  assert.equal(c.byId.get("IL-01")!.applies, "yes");
  // Unknown county: asked, in plain words.
  const g = factsFromVestaLoan({ ...vLoan, subjectProperty: { ...vLoan.subjectProperty, address: { stateCode: "IL" } } });
  const q = buildChecklist(g, [], undefined, new Date("2026-12-02T18:00:00Z")).toConfirm.find((x) => x.fact === "property_in_cook_kane_peoria_will")!;
  assert.equal(q.effect, "If yes, adds 3 Illinois tasks");
  assert.match(q.taskNames[0], /^IL-01: /);
  // A county outside the APLD list.
  assert.equal(factsFromVestaLoan({ ...vLoan, subjectProperty: { ...vLoan.subjectProperty, address: { stateCode: "IL", county: "DuPage" } } }).flags.property_in_cook_kane_peoria_will, false);
});
