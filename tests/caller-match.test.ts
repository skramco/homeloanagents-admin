import { test } from "node:test";
import assert from "node:assert/strict";
import { candidateFromVesta, loanLast4FromText, maskEmail, matchCallToLoan, matchCallerLive } from "../lib/support/caller-match";
import { readVerifiedToken, verifiedToken } from "../lib/support/callers";

const alice = candidateFromVesta("AAA-1", {
  loanNumber: "2612004821",
  borrowers: [{ firstName: "Alice", lastName: "Homeowner", emailAddress: "Alice@Example.com", phoneNumbers: [{ number: "(415) 555-0101" }] }],
  subjectProperty: { address: { zipCode: "94110-1234" } },
});
const bob = candidateFromVesta("bbb-2", {
  loanNumber: "2612009999",
  borrowers: [{ firstName: "Bob", lastName: "Smith", emailAddress: "bob@example.com", phoneNumbers: [{ number: "+14155550101" }] }],
  subjectProperty: { address: { postalCode: "60601" } },
});

test("candidate keeps what identifies the borrower", () => {
  assert.equal(alice.vestaId, "aaa-1");
  assert.deepEqual(alice.emails, ["alice@example.com"]);
  assert.deepEqual(alice.phones, ["4155550101"]);
  assert.deepEqual(alice.lastNames, ["homeowner"]);
  assert.equal(alice.zip, "94110");
  assert.equal(bob.zip, "60601");
});

test("live: phone on the loan plus last 4 verifies", () => {
  const m = matchCallerLive({ phone: "+1 415 555 0101", loanLast4: "4821" }, [alice, bob]);
  assert.ok(m.verified);
  assert.equal(m.verified && m.candidate.vestaId, "aaa-1");
});

test("live: email said on the call plus last 4 verifies", () => {
  const m = matchCallerLive({ phone: "+13125550000", email: "alice@example.com", loanLast4: "4821" }, [alice, bob]);
  assert.ok(m.verified);
});

test("live: phone alone is never enough; asks for the last 4", () => {
  const m = matchCallerLive({ phone: "4155550101" }, [alice]);
  assert.equal(m.verified, false);
  assert.deepEqual(!m.verified && m.ask, ["loan_last4"]);
});

test("live: unknown phone with last 4 asks for name and ZIP, then verifies", () => {
  const first = matchCallerLive({ phone: "3125550000", loanLast4: "4821" }, [alice, bob]);
  assert.equal(first.verified, false);
  assert.deepEqual(!first.verified && first.ask, ["last_name", "property_zip"]);
  const second = matchCallerLive({ phone: "3125550000", loanLast4: "4821", lastName: "homeowner", zip: "94110" }, [alice, bob]);
  assert.ok(second.verified);
});

test("live: wrong answers give no match and don't say which part was wrong", () => {
  const m = matchCallerLive({ loanLast4: "4821", lastName: "Smith", zip: "94110" }, [alice, bob]);
  assert.equal(m.verified, false);
  assert.equal(!m.verified && m.reason, "no_match");
});

test("live: one phone on two loans picks the loan by last 4", () => {
  const m = matchCallerLive({ phone: "4155550101", loanLast4: "9999" }, [alice, bob]);
  assert.ok(m.verified);
  assert.equal(m.verified && m.candidate.vestaId, "bbb-2");
});

test("after the call: phone or email on a loan matches it; shared phone needs the last 4", () => {
  assert.equal(matchCallToLoan({ id: "1", call_id: "c1", phone: null, email: "alice@example.com" }, [alice, bob])?.candidate.vestaId, "aaa-1");
  assert.equal(matchCallToLoan({ id: "2", call_id: "c2", phone: "4155550101", email: null }, [alice, bob]), null);
  assert.equal(matchCallToLoan({ id: "3", call_id: "c3", phone: "4155550101", email: null, summary: "Caller gave the last four 4821 and asked for status." }, [alice, bob])?.candidate.vestaId, "aaa-1");
  assert.equal(matchCallToLoan({ id: "4", call_id: "c4", phone: "3125550000", email: "new@example.com" }, [alice, bob]), null);
});

test("helpers", () => {
  assert.equal(maskEmail("Alice@Example.com"), "a•••@example.com");
  assert.equal(loanLast4FromText("They said the last 4 of the loan number is 4821."), "4821");
  assert.equal(loanLast4FromText("No numbers here"), null);
});

test("verified token round-trips and rejects tampering and expiry", () => {
  const t = verifiedToken("s3cret", "beta", "aaa-1", 1_000);
  assert.equal(readVerifiedToken("s3cret", t, 2_000)?.vestaId, "aaa-1");
  assert.equal(readVerifiedToken("other", t, 2_000), null);
  assert.equal(readVerifiedToken("s3cret", t, 1_000 + 61 * 60_000), null);
  assert.equal(readVerifiedToken("s3cret", t.replace(/^./, "x"), 2_000), null);
});

test("voice tool auth tolerates pasted prefixes and quotes", async () => {
  const { authorized, cleanToken } = await import("../lib/voice/auth");
  assert.equal(cleanToken(' "Bearer abc123" '), "abc123");
  assert.equal(cleanToken("Bearer Bearer abc123"), "abc123");
  const req = (h: Record<string, string>) => new Request("https://x/", { method: "POST", headers: h });
  assert.ok(authorized(req({ authorization: "Bearer abc123" }), "abc123"));
  assert.ok(authorized(req({ authorization: "Bearer Bearer abc123" }), "abc123"));
  assert.ok(authorized(req({ "x-api-key": "abc123" }), "abc123"));
  assert.ok(!authorized(req({ authorization: "Bearer nope" }), "abc123"));
  assert.ok(!authorized(req({}), "abc123"));
});
