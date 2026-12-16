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
