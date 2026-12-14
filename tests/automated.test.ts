import { test } from "node:test";
import assert from "node:assert/strict";
import { automatedReason } from "../lib/support/automated";

test("DMARC reports are automated, however they arrive", () => {
  assert.equal(automatedReason({ from: '"Seznam.cz" <abuse@seznam.cz>', subject: "Report domain: homeloanagents.com Submitter: seznam.cz", text: "This is a DMARC aggregate report for homeloanagents.com" }), "DMARC report");
  assert.ok(automatedReason({ from: '"noreply-dmarc-support via Customer Support" <support@skramco.com>', subject: "", text: "" }));
  assert.ok(automatedReason({ from: "dmarc-support@wp.pl", subject: "", text: "" }));
  assert.ok(automatedReason({ from: "Customer Support <support@skramco.com>", headers: { "x-original-sender": "noreply-dmarc-support@google.com" } }));
});

test("bounces, postmaster and auto-replies are automated", () => {
  assert.ok(automatedReason({ from: "Mail Delivery Subsystem <mailer-daemon@googlemail.com>", subject: "Delivery Status Notification (Failure)" }));
  assert.ok(automatedReason({ from: "postmaster@outlook.com" }));
  assert.ok(automatedReason({ from: "Dana <dana@example.com>", subject: "Out of office", headers: { "auto-submitted": "auto-replied" } }));
  assert.ok(automatedReason({ from: "Acme <no-reply@acme.com>", subject: "Your receipt" }));
});

test("people asking for help are kept", () => {
  assert.equal(automatedReason({ from: "Dana Rivera <dana@example.com>", subject: "Question about my rate lock", text: "Hi, when does my lock expire?" }), null);
  assert.equal(automatedReason({ from: "Noreen Ply <noreen.ply@example.com>", subject: "Appraisal", headers: { "auto-submitted": "no" } }), null);
  assert.equal(automatedReason({ from: "Sam <sam@example.com>", subject: "Did my DMARC settings block your email?", text: "Hi, I never got the disclosures." }), null);
});
