import { test } from "node:test";
import assert from "node:assert/strict";
import { canRunStageTest, currentStageName, stageMoveBot, stageMoveOptions } from "../lib/tasks/stage-move";

// The stage list Vesta BETA returns on a loan (alphabetical, as Vesta sends it), Dec 2026.
const betaLoan = {
  currentLoanStage: "Origination",
  loanStages: ["Canceled/Withdrawn", "Declined", "Docs", "Funding", "Origination", "Processing", "Repurchased", "Setup", "Shipped", "Sold", "Underwriting"].map((templateName) => ({ templateName })),
};

test("stage options follow the process order, skip the current stage and never offer cancel or decline", () => {
  assert.deepEqual(stageMoveOptions(betaLoan, "Origination"), ["Processing", "Setup", "Underwriting", "Docs", "Funding", "Shipped", "Repurchased", "Sold"]);
});

test("each stage move goes to the bot that owns that part of the process", () => {
  assert.equal(stageMoveBot("Processing"), "intake_setup");
  assert.equal(stageMoveBot("Underwriting"), "conditions");
  assert.equal(stageMoveBot("Docs"), "closing");
  assert.equal(stageMoveBot("Funding"), "funding");
  assert.equal(stageMoveBot("Shipped"), "post_close");
  assert.equal(stageMoveBot("Canceled/Withdrawn"), null);
  assert.equal(stageMoveBot("Declined"), null);
});

test("the live Vesta stage wins over the saved copy", () => {
  assert.equal(currentStageName(betaLoan, "Underwriting"), "Origination");
  assert.equal(currentStageName(null, "Underwriting"), "Underwriting");
  assert.equal(currentStageName({}, null), null);
});

test("the BETA test shortcut is for Mark or Lorinn on BETA only", () => {
  assert.equal(canRunStageTest("Mark", "beta"), true);
  assert.equal(canRunStageTest("Lorinn", "beta"), true);
  assert.equal(canRunStageTest("Mark", "prod"), false);
  assert.equal(canRunStageTest("Processor 1", "beta"), false);
  assert.equal(canRunStageTest(null, "beta"), false);
});

import { ALWAYS_TASKS, TASK_ACTIONS, autoOn, canAlways } from "../lib/tasks/task-kinds";

test("Always: internal bot work only (Mark, 2026-12-16 option A)", () => {
  // Compliance runs stay inside Vesta. AUS depends on the product, so a person decides each loan.
  assert.equal(canAlways("SU-08"), false);
  assert.ok(canAlways("DS-02"));
  assert.ok(canAlways("CT-03"));
  // Credit pulls, borrower consent and pricing (rate) always need a person's click.
  assert.equal(canAlways("SU-06"), false);
  assert.equal(canAlways("SU-04"), false);
  assert.equal(canAlways("SU-09"), false);
  assert.equal(canAlways("SU-01"), false);
  for (const id of ALWAYS_TASKS) assert.equal(TASK_ACTIONS[id].reach, "internal");
  assert.ok(autoOn({ beta: ["DS-02"] }, "beta", "DS-02"));
  assert.equal(autoOn({ beta: ["DS-02"] }, "prod", "DS-02"), false);
  assert.equal(autoOn({ beta: ["SU-08"] }, "beta", "SU-08"), false);
  // A stored id that isn't allowed never turns on.
  assert.equal(autoOn({ beta: ["SU-06"] }, "beta", "SU-06"), false);
});

test("there is no Quality Control stage; clear to close belongs to Underwriting", async () => {
  const { VESTA_STAGES, matchStage } = await import("../lib/tasks/stages");
  assert.ok(!VESTA_STAGES.some((s) => /quality/i.test(s.name)));
  assert.equal(VESTA_STAGES[matchStage("Quality Control").index].name, "Underwriting");
  assert.equal(VESTA_STAGES[matchStage("Docs").index].name, "Docs");
  assert.equal(VESTA_STAGES[matchStage("Shipped").index].name, "Shipped");
  assert.ok(VESTA_STAGES.find((s) => s.name === "Underwriting")!.phases.includes("Clear to close"));
  assert.equal(stageMoveBot("Docs"), "closing");
  assert.equal(stageMoveBot("Funding"), "funding");
});
