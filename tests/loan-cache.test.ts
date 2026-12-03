import { test } from "node:test";
import assert from "node:assert/strict";
import { staleLoans, type CachedDetail } from "../lib/vesta/loan-cache";
import type { Loan } from "../lib/types";

const loan = (id: string, vestaUpdatedAt: string | null): Loan => ({ id: `v-${id}`, name: id, vestaUpdatedAt }) as unknown as Loan;
const copy = (fetchedAt: string, vestaUpdatedAt: string | null): CachedDetail => ({ loan: {}, conditions: [], fetchedAt, vestaUpdatedAt });
const now = Date.parse("2026-12-03T20:00:00Z");

test("only loans that changed are refetched", () => {
  const cached = new Map([
    ["same", copy("2026-12-03T19:00:00Z", "2026-12-03T10:00:00.000Z")],
    ["newer", copy("2026-12-03T19:00:00Z", "2026-12-03T10:00:00.000Z")],
    ["hooked", copy("2026-12-03T19:00:00Z", "2026-12-03T10:00:00.000Z")],
    ["old", copy("2026-11-20T19:00:00Z", "2026-11-20T10:00:00.000Z")],
    ["nodate", copy("2026-12-03T10:00:00Z", null)],
    ["nodate-fresh", copy("2026-12-03T18:00:00Z", null)],
  ]);
  const events = new Map([["hooked", "2026-12-03T19:30:00Z"], ["same", "2026-12-03T18:00:00Z"]]);
  const out = staleLoans(
    [
      loan("same", "2026-12-03T10:00:00.000Z"),
      loan("newer", "2026-12-03T12:00:00.000Z"),
      loan("hooked", "2026-12-03T10:00:00.000Z"),
      loan("old", "2026-11-20T10:00:00.000Z"),
      loan("nodate", null),
      loan("nodate-fresh", null),
      loan("brand-new", null),
    ],
    cached,
    events,
    now,
  );
  assert.deepEqual(
    out.map((x) => `${x.loan.name}:${x.why}`),
    ["brand-new:new", "newer:changed", "hooked:webhook", "old:old", "nodate:old"],
  );
});
