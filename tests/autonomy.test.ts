import test from "node:test";
import assert from "node:assert/strict";
import { qualifies, type Score } from "../lib/autonomy";

const score = (o: Partial<Score>): Score => ({ key: "msg:Daily update", label: "Daily update", kind: "message", reviewed: 0, clean: 0, edited: 0, rejected: 0, failed: 0, recent: [], categories: {}, last: null, ...o });

test("needs enough reviews before it can move up", () => {
  assert.equal(qualifies(score({ reviewed: 5, clean: 5, recent: Array(5).fill(true) })).ok, false);
});

test("qualifies at 95% with a clean last 10", () => {
  const recent = [...Array(19).fill(true), false];
  assert.equal(qualifies(score({ reviewed: 20, clean: 19, recent })).ok, true);
});

test("a recent miss blocks it", () => {
  const recent = [false, ...Array(39).fill(true)];
  assert.equal(qualifies(score({ reviewed: 40, clean: 39, recent })).ok, false);
});

test("a low rate blocks it", () => {
  const recent = [...Array(10).fill(true), ...Array(10).fill(false)];
  assert.equal(qualifies(score({ reviewed: 20, clean: 10, recent })).ok, false);
});
