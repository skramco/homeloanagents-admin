import { test } from "node:test";
import assert from "node:assert/strict";
import { addressBody, appGaps, parseAddress, parseSsn, secureEmail, ssnBody, ssnLast4 } from "../lib/app-gaps";
import { readSecureToken, secureToken } from "../lib/secure-link";

test("finds a missing SSN and property address", () => {
  assert.deepEqual(appGaps({ borrowers: [{ taxIdentifier: null }], subjectProperty: { address: { line: null } } }), ["ssn", "address"]);
  assert.deepEqual(appGaps({ borrowers: [{ taxIdentifier: "200-22-0000" }], subjectProperty: { address: { line: "1 Main St" } } }), []);
  assert.equal(ssnLast4({ borrowers: [{ taxIdentifier: "200-22-0123" }] }), "0123");
});

test("checks SSNs and addresses before they go to Vesta", () => {
  const ok = parseSsn("123 45 6789");
  assert.ok(ok.ok && ok.value === "123-45-6789" && ok.type === "SocialSecurityNumber");
  assert.deepEqual(ssnBody(ok.ok ? ok : { value: "", type: "" }), { taxIdentifier: "123-45-6789", taxIdentifierType: "SocialSecurityNumber" });
  const itin = parseSsn("912-70-1234");
  assert.ok(itin.ok && itin.type === "IndividualTaxpayerIdentificationNumber");
  for (const bad of ["12345678", "000-12-3456", "666-12-3456", "123-00-4567", "123-45-0000"]) assert.equal(parseSsn(bad).ok, false, bad);
  const a = parseAddress({ line: "12 Oak St", city: "Springfield", state: "mo", zip: "65804-1234" });
  assert.ok(a.ok);
  if (a.ok) assert.deepEqual(addressBody(a.value), { address: { line: "12 Oak St", city: "Springfield", stateCode: "MO", zipCode: "65804" } });
  assert.equal(parseAddress({ line: "Oak St", city: "X", state: "MO", zip: "65804" }).ok, false);
  assert.equal(parseAddress({ line: "1 Oak St", city: "X", state: "ZZ", zip: "65804" }).ok, false);
});

test("the secure email carries a link, never the items", () => {
  const e = secureEmail("Ana", ["ssn", "address"], "https://x/secure/t", "7 days");
  assert.match(e.body, /Hi Ana/);
  assert.match(e.body, /https:\/\/x\/secure\/t/);
  assert.match(e.body, /don't send these by email/);
});

test("secure link tokens are signed, scoped and expire", () => {
  process.env.BORROWER_LINK_SECRET = "x".repeat(40);
  const id = "1a070f6a-1486-4608-a845-5e5d7f01086e";
  const t = secureToken("beta", id)!;
  assert.deepEqual(readSecureToken(t), { env: "beta", vestaId: id });
  assert.equal(readSecureToken(t, Date.now() + 8 * 86400_000), null);
  assert.equal(readSecureToken(t.slice(0, -2) + "zz"), null);
});
