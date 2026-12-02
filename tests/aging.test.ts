import { test } from "node:test";
import assert from "node:assert/strict";
import { ageText, loanAging } from "../lib/aging";
import { DEFAULT_TARGETS } from "../lib/tasks/targets";
import { activeLoan } from "../lib/tasks/stages";
import type { Loan } from "../lib/types";

const loan = (vestaStage: string): Loan => ({
  id: "v-abc", name: "Test Borrower", state: "TX", purpose: "Refi", amount: "$1", program: "Conv", stage: 6, health: "ok", owner: "Processor 2",
  waiting: "", bot: "", botNow: "", lastContact: "", lock: "", closing: "", vesta: "#1 · x", trid: "", tridState: "ok",
  consent: { aiDisclosure: null, tcpa: null, esign: null, recording: null }, dates: [], gaps: [], conditions: [], source: "vesta", vestaStage,
});

test("a loan past its stage target is stuck, with the reason", () => {
  const a = loanAging(loan("Underwriting"), undefined, { stage: "Underwriting", enteredAt: "2026-11-23T18:00:00Z", estimated: false, owner: null, ownerSetBy: null }, DEFAULT_TARGETS, "2026-12-02");
  assert.equal(a.stageName, "Underwriting");
  assert.equal(a.stageDays, 6); // Nov 24, 25, 27 (26 is Thanksgiving), 30, Dec 1, 2
  assert.equal(a.stageTarget, 5);
  assert.ok(a.stuck);
  assert.match(a.stuckWhy ?? "", /Underwriting 6 business days/);
  assert.equal(a.owner, "Processor 2");
  assert.equal(a.ownerAssigned, false);
});

test("the tracked date is ignored once the loan has moved to another stage", () => {
  const a = loanAging(loan("Docs"), undefined, { stage: "Underwriting", enteredAt: "2026-11-01T18:00:00Z", estimated: false, owner: "Mark", ownerSetBy: "Mark" }, DEFAULT_TARGETS, "2026-12-02");
  assert.equal(a.stageDays, null);
  assert.equal(a.stuck, false);
  assert.equal(a.owner, "Mark");
});

test("shipped and canceled loans are not active", () => {
  assert.equal(activeLoan(loan("Shipped")), false);
  assert.equal(activeLoan(loan("Canceled/Withdrawn")), false);
  assert.equal(activeLoan(loan("Post Closing")), true);
});

test("ageText reads like a person would say it", () => {
  const now = Date.parse("2026-12-02T20:00:00Z");
  assert.equal(ageText("2026-12-02T19:15:00Z", now), "45m");
  assert.equal(ageText("2026-12-02T15:00:00Z", now), "5h");
  assert.equal(ageText("2026-11-30T16:00:00Z", now), "2d 4h");
  assert.equal(ageText("2026-11-20T20:00:00Z", now), "12d");
});
