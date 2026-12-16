import { test } from "node:test";
import assert from "node:assert/strict";
import { TEMPLATES } from "../lib/tasks/map";
import { DONE_STEP, STEP_IDS, stepsFor } from "../lib/tasks/task-steps";
import { ALWAYS_TASKS, TASK_ACTIONS, canAlways } from "../lib/tasks/task-kinds";
import { deliveryNote, externalDeliveryBody, findDelivery } from "../lib/tasks/delivery";
import { checkGrokAnswer, keywordCheck, snapshotLines } from "../lib/tasks/bot-check";

test("every task on the map has its own steps to complete", () => {
  const missing = TEMPLATES.filter((t) => stepsFor(t.id).length < 2 && !/-(DOC|CP|DRY)$/.test(t.id)).map((t) => t.id);
  assert.deepEqual(missing, []);
  for (const t of TEMPLATES) assert.ok(stepsFor(t.id).length >= 2, `${t.id} has steps`);
  const unknown = STEP_IDS.filter((id) => !TEMPLATES.some((t) => t.id === id));
  assert.deepEqual(unknown, [], "steps written for ids that aren't on the map");
});

test("tasks with no button end with how Done works; self-completing ones don't", () => {
  assert.equal(stepsFor("PR-31").at(-1), DONE_STEP);
  assert.notEqual(stepsFor("SU-06").at(-1), DONE_STEP);
  assert.match(stepsFor("DS-05").join(" "), /Check Vesta/);
  assert.match(stepsFor("CA-DOC")[0], /California/);
});

test("delivery tasks may be Always (internal: read Vesta, write a note); borrower-facing ones still can't", () => {
  for (const id of ["DS-05", "DS-06", "DS-07", "CT-08"]) assert.ok(canAlways(id), id);
  assert.ok(!canAlways("DS-03"));
  assert.ok(!canAlways("SU-06"));
  assert.ok(ALWAYS_TASKS.includes("DS-02"));
  assert.equal(TASK_ACTIONS["DS-05"].delivery?.types[0], "HomeLoanToolkit");
});

test("findDelivery reads loanDeliveries, skips failed ones, and falls back to the loan's sent date", () => {
  const loan = {
    loanDeliveries: [
      { id: "a", deliveryType: "HomeLoanToolkit", disclosureStatus: "Failed", sentTimestamp: "2026-12-14T18:00:00Z" },
      { id: "b", deliveryType: "HomeLoanToolkit", disclosureStatus: "Sent", sentTimestamp: "2026-12-15T18:00:00Z", borrowerReceiptEvents: [{ borrowerId: "x", receivedTimestamp: "2026-12-16T17:00:00Z" }] },
      { id: "c", deliveryType: "LoanEstimate", disclosureStatus: "Sent", sentTimestamp: "2026-12-15T18:00:00Z", ssplDelivered: false },
    ],
    homeCounselingDisclosureInitialSentDate: "2026-12-15",
  };
  const t = findDelivery(loan, ["HomeLoanToolkit"]);
  assert.ok(t.found && t.deliveryId === "b" && t.receivedAt);
  if (t.found) assert.match(deliveryNote("Your Home Loan Toolkit", t), /delivered through Vesta on Dec 15, 2026, received Dec 16, 2026/);
  assert.ok(findDelivery(loan, ["HomeCounselingDisclosure"]).found);
  assert.equal(findDelivery(loan, ["SSPL", "LoanEstimate"]).found, false, "an LE without the SSPL doesn't prove the SSPL");
  const none = findDelivery({ loanDeliveries: [loan.loanDeliveries[0]] }, ["HomeLoanToolkit"]);
  assert.ok(!none.found && /failed/.test(none.why));
  const body = externalDeliveryBody("Form4506C", "2026-12-15", ["b1"], true) as Record<string, unknown>;
  assert.equal(body.deliveryType, "Form4506C");
  assert.equal(body.manualDisclosureStatus, "Completed");
});

test("the bot's proof must be lines of the Vesta snapshot, and its note can't add numbers", () => {
  const lines = snapshotLines({ loan: { loanNumber: "1112344", subjectProperty: { titleOrderedDate: "2026-12-15", id: "zzz" } }, documents: [{ name: "Title commitment", status: "Accepted" }], notes: [], conditions: [], contacts: [], disclosures: [] });
  assert.ok(lines.includes("document: Title commitment (Accepted)"));
  assert.ok(!lines.some((l) => l.includes("zzz")), "ids are left out");
  const t = { task: "Review title commitment", output: "Title review notes" };
  const ok = checkGrokAnswer(t, lines, { status: "done", found: ["document: Title commitment (Accepted)"], note: "Title commitment for loan 1112344 is on file." });
  assert.equal(ok.status, "done");
  const made = checkGrokAnswer(t, lines, { status: "done", found: ["document: Survey"], note: "Survey ordered on 12/20." });
  assert.equal(made.status, "unclear");
  assert.ok(made.why);
  assert.equal(keywordCheck({ task: "Order title commitment", output: "Title order" }, lines, "x").found[0], "document: Title commitment (Accepted)");
});

test("tasks that need a sign-off say who signs, and that Done signs off when it's you", () => {
  const last = stepsFor("SU-03").at(-1)!;
  assert.match(last, /^Sign-off: MLO \(Mark\)/);
  assert.match(last, /Done signs off/);
  assert.ok(!stepsFor("SU-03").join(" ").includes("Compliance signs off"));
  assert.match(stepsFor("FN-04").at(-1)!, /two different people/);
  assert.ok(!stepsFor("PR-31").some((s) => s.startsWith("Sign-off")));
});
