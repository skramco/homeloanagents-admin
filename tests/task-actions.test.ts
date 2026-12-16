import { test } from "node:test";
import assert from "node:assert/strict";
import { ALWAYS_TASKS, TASK_ACTIONS, canAlways } from "../lib/tasks/task-kinds";
import { TEMPLATE_BY_ID } from "../lib/tasks/map";
import { jobText, JOB_PATH } from "../lib/vesta/work";
import { factLines, inventedNumbers, templateNote } from "../lib/note-draft";

test("every task button names the Vesta call it makes, and points at a real task", () => {
  for (const [id, a] of Object.entries(TASK_ACTIONS)) {
    assert.ok(TEMPLATE_BY_ID.get(id), `${id} is in the task map`);
    assert.match(a.calls, /^(GET|POST|PUT|PATCH) \//, `${id} names its call`);
  }
});

test("title, escrow, closing agent and insurance tasks add a company to the loan, with Vesta's own contact types", () => {
  assert.equal(TASK_ACTIONS["PR-02"].contact?.type, "TitleAgent");
  assert.equal(TASK_ACTIONS["PR-03"].contact?.type, "EscrowAgent");
  assert.equal(TASK_ACTIONS["PR-22"].contact?.type, "FloodInsuranceAgent");
  for (const id of ["PR-02", "PR-03", "AL-02", "KY-03", "VA-03", "PR-20", "CT-13", "PR-22"]) assert.equal(TASK_ACTIONS[id].kind, "contact");
});

test("Always stays limited to the compliance runs; disclosures always need a click", () => {
  assert.deepEqual([...ALWAYS_TASKS].sort(), ["CT-03", "DS-02"]);
  assert.equal(TASK_ACTIONS["DS-03"].reach, "borrower");
  assert.equal(canAlways("DS-03"), false);
});

test("disclosure jobs are read from Vesta's preview and send endpoints, and a DocMagic login failure says so", () => {
  assert.equal(JOB_PATH["disclosure-preview"], "disclosures/preview");
  assert.equal(JOB_PATH["disclosure-send"], "disclosures/send");
  const r = jobText("disclosure-preview", { jobStatus: "Failed", errors: ["Failed to authenticate with DocMagic: please contact your administrator"] });
  assert.equal(r.done, true);
  assert.equal(r.ok, false);
  assert.match(r.text, /DocMagic login/);
  assert.equal(jobText("disclosure-send", { jobStatus: "Running" }).done, false);
});

test("note drafts: facts are listed, the plain draft leaves blanks, and made-up numbers are caught", () => {
  const f = { subject: "Open title", doneMeans: "Title order confirmation.", loanNumber: "1112344", contacts: ["Title Agent: Priority Title & Escrow, LLC (Joseph LaMontagne)"], hint: "" };
  assert.ok(factLines(f).includes("Loan: #1112344"));
  assert.match(templateNote(f), /Priority Title/);
  assert.match(templateNote(f), /\[date\]/);
  assert.equal(templateNote({ ...f, hint: "Ordered title, #A-77" }), "Ordered title, #A-77");
  assert.deepEqual(inventedNumbers("Ordered for loan 1112344, order [order #]", factLines(f).join("\n")), []);
  assert.deepEqual(inventedNumbers("Ordered on 12/18 for loan 1112344", factLines(f).join("\n")), ["12", "18"]);
});
