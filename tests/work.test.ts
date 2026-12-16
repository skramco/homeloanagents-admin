import { test } from "node:test";
import assert from "node:assert/strict";
import { FIELD_BY_KEY, parseField, patchPath, readWorkData, employmentIncomeBody } from "../lib/vesta/work";

const f = (k: string) => FIELD_BY_KEY.get(k)!;

test("typed values are checked and converted for Vesta", () => {
  assert.deepEqual(parseField(f("loan.loanAmount"), "$1,100,000"), { ok: true, value: 1100000 });
  assert.deepEqual(parseField(f("property.numberOfUnits"), "1"), { ok: true, value: 1 });
  assert.equal(parseField(f("property.numberOfUnits"), "1.5").ok, false);
  assert.equal(parseField(f("borrower.emailAddress"), "not-an-email").ok, false);
  assert.equal(parseField(f("borrower.dateOfBirth"), "12/01/1980").ok, false);
  assert.deepEqual(parseField(f("property.intendedUsageType"), "PrimaryResidence"), { ok: true, value: "PrimaryResidence" });
  assert.equal(parseField(f("property.intendedUsageType"), "Vacation").ok, false);
  assert.deepEqual(parseField(f("borrower.firstName"), "  "), { ok: true, value: null });
});

test("each section writes to its own Vesta endpoint", () => {
  assert.equal(patchPath("loan", "abc", null), "/loans/abc");
  assert.equal(patchPath("property", "abc", null), "/loans/abc/subject-property");
  assert.equal(patchPath("borrower", "abc", "b1"), "/loans/abc/borrowers/b1");
  assert.equal(patchPath("borrower", "abc", null), null);
});

test("the work tab reads the BETA test loan: no income and no TRID date yet", () => {
  const loan = {
    loanAmount: 1100000,
    loanPurpose: "Purchase",
    borrowers: [{ id: "b1", firstName: "HLA", lastName: "Tester", emailAddress: "t@example.com", citizenshipType: "USCitizen" }],
    subjectProperty: { propertyType: "SingleFamily", numberOfUnits: 1, estimatedValueAmount: 1200000, intendedUsageType: "PrimaryResidence", address: { line: "2140 S Fremont Ave" } },
    allBorrowerHasRequiredInfoForDisclosure: false,
  };
  const d = readWorkData("abc", loan);
  assert.equal(d.borrowerId, "b1");
  assert.equal(d.values["loan.loanAmount"], "1100000");
  assert.equal(d.values["property.intendedUsageType"], "PrimaryResidence");
  assert.equal(d.tridDate, null);
  assert.deepEqual(d.application.map((a) => a.ok), [true, false, false, true, true, true]);
  const withIncome = readWorkData("abc", { ...loan, incomes: [{ id: "i1", incomeType: "Employment", employer: { name: "Google" }, statedEmploymentBaseIncome: { amount: 10000, amountType: "Monthly" } }], tridTriggeredDate: "2026-12-15" });
  assert.deepEqual(withIncome.incomes, [{ id: "i1", label: "Employment · Google", monthly: 10000 }]);
  assert.equal(withIncome.tridDate, "2026-12-15");
});

test("a new income matches the shape of Vesta's spec example", () => {
  assert.deepEqual(employmentIncomeBody("b1", "Google", 10000), {
    borrowerId: "b1",
    incomeType: "Employment",
    payType: "Salaried",
    employer: { employmentClassificationType: "Primary", status: "Current", name: "Google" },
    statedEmploymentBaseIncome: { amount: 10000, amountType: "Monthly" },
  });
});

test("yes/no fields and AUS job results read in plain words", async () => {
  const { ausJobText } = await import("../lib/vesta/work");
  assert.deepEqual(parseField(f("borrower.intentToOccupy"), "true"), { ok: true, value: true });
  assert.equal(parseField(f("borrower.intentToOccupy"), "maybe").ok, false);
  assert.equal(ausJobText({ jobStatus: "InProgress", errors: [] }).done, false);
  const lpa = ausJobText({ jobStatus: "Failed", errors: ["Borrower's DOB is required when the Party Role Type is Borrower."] });
  assert.equal(lpa.ok, false);
  assert.match(lpa.text, /DOB is required/);
  assert.match(ausJobText({ jobStatus: "Failed", errors: ["User not authenticated"] }).text, /AUS login/);
  assert.equal(ausJobText({ jobStatus: "Completed", errors: [] }).ok, true);
});

test("a credit pull goes to Factual Data for every borrower, all three bureaus", async () => {
  const { creditPullBody, jobText } = await import("../lib/vesta/work");
  const one = creditPullBody(["b1"], "Hard", "Electronic");
  assert.equal(one.requestType, "Individual");
  assert.equal(one.selectedCreditProvider, "FactualData");
  assert.deepEqual(one.borrowers, [{ borrowerId: "b1", consentType: "Electronic" }]);
  assert.equal(one.pullEquifax && one.pullExperian && one.pullTransUnion, true);
  assert.equal(creditPullBody(["b1", "b2"], "Soft", "Verbal").requestType, "Joint");
  assert.match(jobText("credit", { jobStatus: "Failed", errors: ["User not authenticated"] }).text, /credit vendor login/);
});
