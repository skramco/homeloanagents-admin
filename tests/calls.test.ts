import { test } from "node:test";
import assert from "node:assert/strict";
import { callDraft, existingBorrowerCalls } from "../lib/support/calls";
import type { LoanContext } from "../lib/drafts";
import type { Loan } from "../lib/types";

const loan = { id: "v-AAA-1", name: "Alice Homeowner", stage: 2, owner: "Processor 1", source: "vesta" } as unknown as Loan;
const ctx: LoanContext = {
  loan,
  vLoan: { loanNumber: "2612004821", borrowers: [{ firstName: "Alice", lastName: "Homeowner", emailAddress: "alice@example.com", phoneNumbers: [{ number: "4155550101" }] }] },
  conditions: [],
};
const call = (id: string, phone: string | null, email: string | null, at = "2026-12-16T20:00:00Z") =>
  ({ id, call_id: `c-${id}`, phone, email, name: "Alice Homeowner", transcript: null, summary: "Asked for the status of her loan.", recap_sent_at: null, created_at: at });

test("a call from a borrower with a loan becomes a status email to the email on file", () => {
  const out = existingBorrowerCalls([call("1", "+14155550101", null), call("2", "3125550000", "new@example.com")], [], [ctx]);
  assert.equal(out.length, 1);
  const d = callDraft(out[0]);
  assert.equal(d.id, "support-call-c-1");
  assert.equal(d.to, "alice@example.com");
  assert.equal(d.loanId, "v-AAA-1");
  assert.equal(d.inbound?.channel, "Phone call");
  assert.match(d.body, /Where you are:/);
  assert.match(d.body, /support@homeloanagents\.com/);
});

test("a status email asked for on the call merges with that call", () => {
  const req = { key: "voice-request:beta:c-1", env: "beta" as const, vestaId: "aaa-1", callId: "c-1", phone: null, by: "Phone call", at: "2026-12-16T19:59:00Z" };
  const out = existingBorrowerCalls([call("1", "+14155550101", null)], [req], [ctx]);
  assert.equal(out.length, 1);
  assert.match(callDraft(out[0]).body, /status update you asked for/);
  assert.equal(out[0].by, "Verified on the call by the voice agent");
});

test("a verified request from another phone still drafts, once", () => {
  const req = { key: "voice-request:beta:abcd1234", env: "beta" as const, vestaId: "aaa-1", callId: null, phone: null, by: "Phone call", at: "2026-12-16T19:59:00Z" };
  const out = existingBorrowerCalls([], [req], [ctx]);
  assert.equal(out.length, 1);
  assert.equal(callDraft(out[0]).id, "support-call-abcd1234");
});

test("pipeline: a matched call comes off the Leads list and shows on the loan", async () => {
  const { foldExistingBorrowerCalls, callLeadToLoan } = await import("../lib/data");
  const { candidateFromVesta } = await import("../lib/support/caller-match");
  const rows = [call("1", "+14155550101", null), call("2", "3125550000", "new@example.com")];
  const vestaLoan = { ...loan, lastContact: "—" } as Loan;
  const out = foldExistingBorrowerCalls(rows, rows.map(callLeadToLoan), [vestaLoan], [candidateFromVesta("aaa-1", ctx.vLoan)]);
  assert.deepEqual(out.leads.map((l) => l.id), ["call-2"]);
  assert.match(out.loans[0].lastContact, /Borrower called the phone line/);
});
