import { test } from "node:test";
import assert from "node:assert/strict";
import { bucketReviews, completeReview, scheduleInitialReviews, ReviewError } from "../src/reviews.ts";
import type { NewReview, Review } from "../src/reviews.ts";

const withIds = (news: NewReview[], startId = 1): Review[] =>
  news.map((r, i) => ({ ...r, id: startId + i }));

test("first completion creates reviews at +1, +7 and +30 calendar days", () => {
  const made = scheduleInitialReviews(10, "2026-10-28", []);
  assert.deepEqual(
    made.map((r) => [r.kind, r.dueDate, r.status]),
    [
      ["first", "2026-10-29", "pending"],
      ["second", "2026-11-04", "pending"],
      ["third", "2026-11-27", "pending"],
    ],
  );
  assert.ok(made.every((r) => r.lessonId === 10 && r.sourceReviewId === null));
});

test("scheduling crosses a year boundary correctly", () => {
  const made = scheduleInitialReviews(1, "2026-12-20", []);
  assert.deepEqual(made.map((r) => r.dueDate), ["2026-12-21", "2026-12-27", "2027-01-19"]);
});

test("completing the same lesson again does not create a second set", () => {
  const existing = withIds(scheduleInitialReviews(10, "2026-10-28", []));
  assert.deepEqual(scheduleInitialReviews(10, "2026-11-15", existing), []);
});

test("another lesson's reviews do not block this lesson's initial reviews", () => {
  const other = withIds(scheduleInitialReviews(99, "2026-10-28", []));
  assert.equal(scheduleInitialReviews(10, "2026-10-28", other).length, 3);
});

test("one completed initial review alone still blocks re-scheduling", () => {
  const existing = withIds(scheduleInitialReviews(10, "2026-10-28", []));
  const { review } = completeReview(existing[0], existing, { rating: "easy", completedOn: "2026-10-29" });
  assert.deepEqual(scheduleInitialReviews(10, "2026-10-30", [review, existing[1], existing[2]]), []);
});

test("remembered and easy complete the review with no follow-up", () => {
  for (const rating of ["remembered", "easy"] as const) {
    const existing = withIds(scheduleInitialReviews(10, "2026-10-28", []));
    const { review, followUp } = completeReview(existing[0], existing, {
      rating,
      completedOn: "2026-10-29",
      notes: "  solid  ",
    });
    assert.equal(review.status, "completed");
    assert.equal(review.rating, rating);
    assert.equal(review.completedOn, "2026-10-29");
    assert.equal(review.notes, "solid");
    assert.equal(followUp, null);
  }
});

test("forgot schedules a follow-up for the next calendar day", () => {
  const existing = withIds(scheduleInitialReviews(10, "2026-10-28", []));
  const { followUp } = completeReview(existing[0], existing, { rating: "forgot", completedOn: "2026-10-29" });
  assert.equal(followUp?.dueDate, "2026-10-30");
  assert.equal(followUp?.kind, "followup");
  assert.equal(followUp?.sourceReviewId, existing[0].id);
  assert.equal(followUp?.status, "pending");
});

test("difficult schedules a follow-up three calendar days later", () => {
  const existing = withIds(scheduleInitialReviews(10, "2026-10-28", []));
  const { followUp } = completeReview(existing[1], existing, { rating: "difficult", completedOn: "2026-11-04" });
  assert.equal(followUp?.dueDate, "2026-11-07");
});

test("follow-up counts from the day the review was done, not the day it was due", () => {
  const existing = withIds(scheduleInitialReviews(10, "2026-10-28", [])); // first due 10-29
  const { followUp } = completeReview(existing[0], existing, { rating: "forgot", completedOn: "2026-11-03" });
  assert.equal(followUp?.dueDate, "2026-11-04");
});

test("completing a review never regenerates the original three dates", () => {
  const existing = withIds(scheduleInitialReviews(10, "2026-10-28", []));
  const { review, followUp } = completeReview(existing[0], existing, { rating: "forgot", completedOn: "2026-10-29" });
  assert.equal(followUp?.kind, "followup");
  const after = [review, existing[1], existing[2], ...withIds([followUp!], 4)];
  assert.deepEqual(scheduleInitialReviews(10, "2026-10-29", after), []);
  assert.deepEqual(
    after.filter((r) => r.kind !== "followup").map((r) => r.dueDate),
    ["2026-10-29", "2026-11-04", "2026-11-27"],
  );
});

test("no second follow-up is created for the same originating review", () => {
  const existing = withIds(scheduleInitialReviews(10, "2026-10-28", []));
  const alreadyThere: Review = {
    id: 4, lessonId: 10, kind: "followup", dueDate: "2026-10-30", status: "pending",
    rating: null, completedOn: null, notes: null, sourceReviewId: existing[0].id,
  };
  const { followUp } = completeReview(existing[0], [...existing, alreadyThere], {
    rating: "forgot",
    completedOn: "2026-10-29",
  });
  assert.equal(followUp, null);
});

test("a follow-up that is itself rated forgot chains exactly one more follow-up", () => {
  const existing = withIds(scheduleInitialReviews(10, "2026-10-28", []));
  const first = completeReview(existing[0], existing, { rating: "forgot", completedOn: "2026-10-29" });
  const fu: Review = { ...first.followUp!, id: 4 };
  const second = completeReview(fu, [...existing, fu], { rating: "forgot", completedOn: "2026-10-30" });
  assert.equal(second.followUp?.dueDate, "2026-10-31");
  assert.equal(second.followUp?.sourceReviewId, 4);
});

test("an already completed review cannot be completed again", () => {
  const existing = withIds(scheduleInitialReviews(10, "2026-10-28", []));
  const { review } = completeReview(existing[0], existing, { rating: "easy", completedOn: "2026-10-29" });
  assert.throws(
    () => completeReview(review, existing, { rating: "forgot", completedOn: "2026-10-30" }),
    (e: unknown) => e instanceof ReviewError && e.code === "ALREADY_COMPLETED",
  );
});

test("invalid ratings and dates are rejected", () => {
  const existing = withIds(scheduleInitialReviews(10, "2026-10-28", []));
  assert.throws(
    () => completeReview(existing[0], existing, { rating: "meh" as never, completedOn: "2026-10-29" }),
    (e: unknown) => e instanceof ReviewError && e.code === "INVALID_RATING",
  );
  assert.throws(() => completeReview(existing[0], existing, { rating: "easy", completedOn: "2026-02-30" }), RangeError);
});

test("bucketReviews splits overdue, due today, next 7 days and completed", () => {
  const today = "2026-10-28";
  const mk = (id: number, dueDate: string, status: Review["status"] = "pending"): Review => ({
    id, lessonId: 1, kind: "first", dueDate, status,
    rating: status === "completed" ? "easy" : null,
    completedOn: status === "completed" ? dueDate : null,
    notes: null, sourceReviewId: null,
  });
  const b = bucketReviews(
    [
      mk(1, "2026-10-27"), // overdue
      mk(2, "2026-10-20"), // overdue, older
      mk(3, "2026-10-28"), // today
      mk(4, "2026-10-29"), // upcoming
      mk(5, "2026-11-04"), // upcoming (exactly +7)
      mk(6, "2026-11-05"), // beyond the week: in no bucket
      mk(7, "2026-10-25", "completed"),
    ],
    today,
  );
  assert.deepEqual(b.overdue.map((r) => r.id), [2, 1]);
  assert.deepEqual(b.dueToday.map((r) => r.id), [3]);
  assert.deepEqual(b.upcoming.map((r) => r.id), [4, 5]);
  assert.deepEqual(b.completed.map((r) => r.id), [7]);
});

test("a review completed early is not counted as due or overdue", () => {
  const r: Review = {
    id: 1, lessonId: 1, kind: "first", dueDate: "2026-10-20", status: "completed",
    rating: "easy", completedOn: "2026-10-19", notes: null, sourceReviewId: null,
  };
  const b = bucketReviews([r], "2026-10-28");
  assert.equal(b.overdue.length + b.dueToday.length + b.upcoming.length, 0);
  assert.equal(b.completed.length, 1);
});
