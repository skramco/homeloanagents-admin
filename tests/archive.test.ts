import { test } from "node:test";
import assert from "node:assert/strict";
import { allowedFrom, STATE_FOR } from "../lib/archive";

test("archive is reversible, delete is final", () => {
  assert.equal(STATE_FOR.archive, "archived");
  assert.ok(allowedFrom("archive", "active"));
  assert.ok(allowedFrom("restore", "archived"));
  assert.ok(!allowedFrom("restore", "active"));
  assert.ok(!allowedFrom("archive", "archived"));
  assert.ok(allowedFrom("delete", "active"));
  assert.ok(allowedFrom("delete", "archived"));
  for (const a of ["archive", "restore", "delete"] as const) assert.ok(!allowedFrom(a, "deleted"), `${a} from deleted`);
});
