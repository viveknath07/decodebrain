/**
 * Spaced-repetition rules, as pure functions (no database, no clock).
 *
 * - First completion of a lesson creates three reviews: +1, +7, +30 days.
 * - Completing a review records a rating. "forgot" adds a follow-up for the
 *   next day; "difficult" adds one three days later. Both are counted from the
 *   day the review was actually done, not the day it was due.
 * - A follow-up is keyed to the review that caused it, so the same event can
 *   never create two. Completing a review never recreates the original three.
 */
import { addDays, assertLocalDate, compareDates } from "./dates.ts";
import type { LocalDate } from "./dates.ts";

export const INITIAL_OFFSETS = { first: 1, second: 7, third: 30 } as const;
export const FOLLOW_UP_OFFSETS = { forgot: 1, difficult: 3 } as const;

export type InitialKind = keyof typeof INITIAL_OFFSETS;
export type ReviewKind = InitialKind | "followup";
export type Rating = "forgot" | "difficult" | "remembered" | "easy";
export type ReviewStatus = "pending" | "completed";

export const RATINGS: readonly Rating[] = ["forgot", "difficult", "remembered", "easy"];
const INITIAL_KINDS = Object.keys(INITIAL_OFFSETS) as InitialKind[];

export interface Review {
  id: number;
  lessonId: number;
  kind: ReviewKind;
  dueDate: LocalDate;
  status: ReviewStatus;
  rating: Rating | null;
  completedOn: LocalDate | null;
  notes: string | null;
  /** For follow-ups: the review whose result caused this one. */
  sourceReviewId: number | null;
}

export type NewReview = Omit<Review, "id">;

export type ReviewErrorCode = "ALREADY_COMPLETED" | "INVALID_RATING";

export class ReviewError extends Error {
  code: ReviewErrorCode;
  constructor(code: ReviewErrorCode, message: string) {
    super(message);
    this.name = "ReviewError";
    this.code = code;
  }
}

export function isRating(value: unknown): value is Rating {
  return typeof value === "string" && (RATINGS as readonly string[]).includes(value);
}

/**
 * Reviews to create when a lesson is completed. Returns [] if the lesson has
 * ever had its initial reviews, so un-completing and re-completing a lesson
 * (or double-clicking Complete) cannot create a second set.
 */
export function scheduleInitialReviews(
  lessonId: number,
  completedOn: LocalDate,
  existing: readonly Review[],
): NewReview[] {
  assertLocalDate(completedOn, "completedOn");
  const alreadyScheduled = existing.some(
    (r) => r.lessonId === lessonId && (INITIAL_KINDS as string[]).includes(r.kind),
  );
  if (alreadyScheduled) return [];
  return INITIAL_KINDS.map((kind) => ({
    lessonId,
    kind,
    dueDate: addDays(completedOn, INITIAL_OFFSETS[kind]),
    status: "pending" as const,
    rating: null,
    completedOn: null,
    notes: null,
    sourceReviewId: null,
  }));
}

export interface CompleteReviewInput {
  rating: Rating;
  completedOn: LocalDate;
  notes?: string | null;
}

export interface CompleteReviewResult {
  review: Review;
  followUp: NewReview | null;
}

export function completeReview(
  review: Review,
  existing: readonly Review[],
  input: CompleteReviewInput,
): CompleteReviewResult {
  if (review.status === "completed") {
    throw new ReviewError("ALREADY_COMPLETED", `Review ${review.id} is already completed`);
  }
  if (!isRating(input.rating)) {
    throw new ReviewError("INVALID_RATING", `Unknown rating: ${String(input.rating)}`);
  }
  assertLocalDate(input.completedOn, "completedOn");

  const completed: Review = {
    ...review,
    status: "completed",
    rating: input.rating,
    completedOn: input.completedOn,
    notes: input.notes?.trim() ? input.notes.trim() : null,
  };

  const needsFollowUp = input.rating === "forgot" || input.rating === "difficult";
  const alreadyHasFollowUp = existing.some((r) => r.sourceReviewId === review.id);
  if (!needsFollowUp || alreadyHasFollowUp) return { review: completed, followUp: null };

  return {
    review: completed,
    followUp: {
      lessonId: review.lessonId,
      kind: "followup",
      dueDate: addDays(input.completedOn, FOLLOW_UP_OFFSETS[input.rating as "forgot" | "difficult"]),
      status: "pending",
      rating: null,
      completedOn: null,
      notes: null,
      sourceReviewId: review.id,
    },
  };
}

export interface ReviewBuckets<T extends Review> {
  overdue: T[];
  dueToday: T[];
  /** Pending, due from tomorrow through the next 7 days (inclusive). */
  upcoming: T[];
  completed: T[];
}

export function bucketReviews<T extends Review>(reviews: readonly T[], today: LocalDate): ReviewBuckets<T> {
  assertLocalDate(today, "today");
  const weekEnd = addDays(today, 7);
  const byDue = (a: T, b: T) => compareDates(a.dueDate, b.dueDate) || a.id - b.id;
  const out: ReviewBuckets<T> = { overdue: [], dueToday: [], upcoming: [], completed: [] };

  for (const r of reviews) {
    if (r.status === "completed") out.completed.push(r);
    else if (r.dueDate < today) out.overdue.push(r);
    else if (r.dueDate === today) out.dueToday.push(r);
    else if (r.dueDate <= weekEnd) out.upcoming.push(r);
  }
  out.overdue.sort(byDue);
  out.dueToday.sort(byDue);
  out.upcoming.sort(byDue);
  out.completed.sort(
    (a, b) => compareDates(b.completedOn ?? "", a.completedOn ?? "") || b.id - a.id,
  );
  return out;
}
