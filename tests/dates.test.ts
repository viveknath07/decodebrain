import { test } from "node:test";
import assert from "node:assert/strict";
import { addDays, diffInDays, isLocalDate, toLocalDate } from "../src/dates.ts";

test("isLocalDate accepts real dates and rejects impossible ones", () => {
  assert.equal(isLocalDate("2026-10-28"), true);
  assert.equal(isLocalDate("2028-02-29"), true); // leap year
  assert.equal(isLocalDate("2026-02-29"), false);
  assert.equal(isLocalDate("2026-13-01"), false);
  assert.equal(isLocalDate("2026-4-5"), false);
  assert.equal(isLocalDate("2026-10-28T00:00:00Z"), false);
  assert.equal(isLocalDate(20261028), false);
});

test("addDays crosses month, year and leap-day boundaries", () => {
  assert.equal(addDays("2026-10-28", 1), "2026-10-29");
  assert.equal(addDays("2026-10-28", 7), "2026-11-04");
  assert.equal(addDays("2026-10-28", 30), "2026-11-27");
  assert.equal(addDays("2026-12-25", 30), "2027-01-24");
  assert.equal(addDays("2028-02-28", 1), "2028-02-29");
  assert.equal(addDays("2027-02-28", 1), "2027-03-01");
  assert.equal(addDays("2026-10-28", -28), "2026-09-30");
  assert.equal(addDays("2026-10-28", 0), "2026-10-28");
});

test("addDays is unaffected by daylight saving transitions", () => {
  // US spring-forward (2026-03-08) and fall-back (2026-11-01); NZ and EU shifts too.
  assert.equal(addDays("2026-03-07", 1), "2026-03-08");
  assert.equal(addDays("2026-03-08", 1), "2026-03-09");
  assert.equal(addDays("2026-10-31", 1), "2026-11-01");
  assert.equal(addDays("2026-11-01", 1), "2026-11-02");
  assert.equal(addDays("2026-03-01", 30), "2026-03-31");
  assert.equal(addDays("2026-10-01", 30), "2026-10-31");
});

test("addDays rejects non-integer offsets and invalid dates", () => {
  assert.throws(() => addDays("2026-10-28", 1.5), RangeError);
  assert.throws(() => addDays("2026-02-30", 1), RangeError);
});

test("diffInDays counts whole calendar days", () => {
  assert.equal(diffInDays("2026-10-28", "2026-10-28"), 0);
  assert.equal(diffInDays("2026-10-28", "2026-11-04"), 7);
  assert.equal(diffInDays("2026-11-04", "2026-10-28"), -7);
  assert.equal(diffInDays("2026-03-07", "2026-03-09"), 2); // across a DST change
});

test("toLocalDate reads local components, not the UTC instant", () => {
  // Built from local components, so it must report the same calendar day in ANY zone.
  assert.equal(toLocalDate(new Date(2026, 9, 28, 0, 30)), "2026-10-28"); // just after local midnight
  assert.equal(toLocalDate(new Date(2026, 9, 28, 23, 45)), "2026-10-28"); // just before local midnight
  assert.equal(toLocalDate(new Date(2026, 2, 8, 12, 0)), "2026-03-08");
  assert.equal(toLocalDate(new Date(2026, 0, 1, 0, 0)), "2026-01-01");
});

test("the naive toISOString approach is the bug this module exists to avoid", () => {
  const justAfterMidnight = new Date(2026, 9, 28, 0, 30);
  const naive = justAfterMidnight.toISOString().slice(0, 10);
  const correct = toLocalDate(justAfterMidnight);
  assert.equal(correct, "2026-10-28");
  // In zones ahead of UTC (e.g. Asia/Kolkata) naive is a day early; in UTC they agree.
  const offsetMinutes = justAfterMidnight.getTimezoneOffset();
  if (offsetMinutes < 0) assert.notEqual(naive, correct);
  else assert.equal(naive, correct);
});
