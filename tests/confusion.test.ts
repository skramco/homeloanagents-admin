import test from "node:test";
import assert from "node:assert/strict";
import { confusionOf } from "../lib/confusion";

test("flags confused replies", () => {
  assert.equal(confusionOf("I already sent my W2 last week"), "Says it was already sent");
  assert.equal(confusionOf("Which document do you need?"), "Asked which document");
  assert.equal(confusionOf("Sorry, I don't understand this email"), "Confused");
});

test("leaves ordinary replies alone", () => {
  assert.equal(confusionOf("Thanks! Uploaded the bank statement."), null);
  assert.equal(confusionOf(null), null);
});
