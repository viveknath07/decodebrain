/**
 * Glue between the pure review rules (reviews.ts) and SQLite.
 * Every write that spans several rows runs in one transaction.
 */
import { withTransaction } from "./db.ts";
import type { Db } from "./db.ts";
import { assertLocalDate } from "./dates.ts";
import type { LocalDate } from "./dates.ts";
import { bucketReviews, completeReview, scheduleInitialReviews } from "./reviews.ts";
import type { CompleteReviewInput, NewReview, Review, ReviewBuckets } from "./reviews.ts";

interface ReviewRow {
  id: number;
  lesson_id: number;
  kind: Review["kind"];
  due_date: string;
  status: Review["status"];
  rating: Review["rating"];
  completed_on: string | null;
  notes: string | null;
  source_review_id: number | null;
}

const rowToReview = (r: ReviewRow): Review => ({
  id: r.id,
  lessonId: r.lesson_id,
  kind: r.kind,
  dueDate: r.due_date,
  status: r.status,
  rating: r.rating,
  completedOn: r.completed_on,
  notes: r.notes,
  sourceReviewId: r.source_review_id,
});

function reviewsForLesson(db: Db, lessonId: number): Review[] {
  const rows = db.prepare("SELECT * FROM reviews WHERE lesson_id = ?").all(lessonId) as ReviewRow[];
  return rows.map(rowToReview);
}

function insertReview(db: Db, r: NewReview): number {
  const res = db
    .prepare(
      `INSERT INTO reviews (lesson_id, kind, due_date, status, source_review_id)
       VALUES (?, ?, ?, 'pending', ?)`,
    )
    .run(r.lessonId, r.kind, r.dueDate, r.sourceReviewId) as { lastInsertRowid: number | bigint };
  return Number(res.lastInsertRowid);
}

/**
 * Marks a lesson completed on `completedOn` and, only the first time, creates its
 * three reviews. Returns how many reviews were created (0 on re-completion).
 */
export function markLessonCompleted(
  db: Db,
  lessonId: number,
  completedOn: LocalDate,
  summary?: string | null,
): { createdReviews: number } {
  assertLocalDate(completedOn, "completedOn");
  return withTransaction(db, () => {
    const lesson = db.prepare("SELECT id FROM lessons WHERE id = ?").get(lessonId);
    if (!lesson) throw new Error(`Lesson ${lessonId} does not exist`);

    // Blank summary means "skipped": keep any summary already saved.
    const cleanSummary = summary?.trim() ? summary.trim() : null;
    db.prepare(
      `UPDATE lessons
         SET status = 'completed', completed_on = ?, summary = COALESCE(?, summary),
             last_active_at = datetime('now')
       WHERE id = ?`,
    ).run(completedOn, cleanSummary, lessonId);

    const fresh = scheduleInitialReviews(lessonId, completedOn, reviewsForLesson(db, lessonId));
    for (const r of fresh) insertReview(db, r);
    return { createdReviews: fresh.length };
  });
}

/** Records a review result, and schedules the follow-up (if the rating calls for one). */
export function completeReviewInDb(
  db: Db,
  reviewId: number,
  input: CompleteReviewInput,
): { review: Review; followUpId: number | null } {
  return withTransaction(db, () => {
    const row = db.prepare("SELECT * FROM reviews WHERE id = ?").get(reviewId) as ReviewRow | undefined;
    if (!row) throw new Error(`Review ${reviewId} does not exist`);
    const review = rowToReview(row);

    const { review: done, followUp } = completeReview(review, reviewsForLesson(db, review.lessonId), input);

    db.prepare(
      `UPDATE reviews SET status = 'completed', rating = ?, completed_on = ?, notes = ?
       WHERE id = ? AND status = 'pending'`,
    ).run(done.rating, done.completedOn, done.notes, reviewId);

    const followUpId = followUp ? insertReview(db, followUp) : null;
    return { review: done, followUpId };
  });
}

export type ReviewWithLesson = Review & { lessonTitle: string; playlistTitle: string; sectionTitle: string };

/** Everything the Revision Queue page needs, bucketed against the caller's local "today". */
export function getReviewBuckets(db: Db, today: LocalDate): ReviewBuckets<ReviewWithLesson> {
  const rows = db
    .prepare(
      `SELECT r.*, l.title AS lesson_title, p.title AS playlist_title, s.title AS section_title
         FROM reviews r JOIN lessons l ON l.id = r.lesson_id JOIN playlists p ON p.id=l.playlist_id JOIN sections s ON s.id=p.section_id`,
    )
    .all() as Array<ReviewRow & { lesson_title: string; playlist_title: string; section_title: string }>;
  return bucketReviews(
    rows.map((r) => ({ ...rowToReview(r), lessonTitle: r.lesson_title, playlistTitle: r.playlist_title, sectionTitle: r.section_title })),
    today,
  );
}
