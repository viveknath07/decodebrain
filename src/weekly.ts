import { addDays, assertLocalDate, type LocalDate } from "./dates.ts";
import type { Db } from "./db.ts";

export interface WeeklySummary {
  startDate: LocalDate;
  endDate: LocalDate;
  lessonsCompleted: number;
  sessions: number;
  studyMinutes: number | null;
  sectionsStudied: string[];
  reviewsCompleted: number;
  overdueReviews: number;
  upcomingReviews: number;
  lowConfidenceLessons: Array<{ id: number; title: string; confidence: number; sectionTitle: string }>;
  nextAction: string | null;
}

/** Activity for the user's local Monday–Sunday week, using stored calendar dates. */
export function getWeeklySummary(db: Db, today: LocalDate): WeeklySummary {
  assertLocalDate(today, "today");
  const [year, month, day] = today.split("-").map(Number);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  const startDate = addDays(today, -((weekday + 6) % 7));
  const endDate = addDays(startDate, 6);
  const lessons = db.prepare(
    "SELECT COUNT(*) AS n FROM lessons WHERE status='completed' AND completed_on BETWEEN ? AND ?",
  ).get(startDate, endDate) as { n: number | bigint };
  const session = db.prepare(
    "SELECT COUNT(*) AS count, SUM(duration_minutes) AS minutes FROM study_sessions WHERE study_date BETWEEN ? AND ?",
  ).get(startDate, endDate) as { count: number | bigint; minutes: number | bigint | null };
  const sections = db.prepare(
    `SELECT DISTINCT s.title FROM study_sessions ss
     JOIN lessons l ON l.id=ss.lesson_id JOIN playlists p ON p.id=l.playlist_id
     JOIN sections s ON s.id=p.section_id WHERE ss.study_date BETWEEN ? AND ? ORDER BY s.position`,
  ).all(startDate, endDate) as Array<{ title: string }>;
  const reviews = db.prepare(
    "SELECT COUNT(*) AS n FROM reviews WHERE status='completed' AND completed_on BETWEEN ? AND ?",
  ).get(startDate, endDate) as { n: number | bigint };
  const overdue = db.prepare(
    "SELECT COUNT(*) AS n FROM reviews WHERE status='pending' AND due_date < ?",
  ).get(today) as { n: number | bigint };
  const upcoming = db.prepare(
    "SELECT COUNT(*) AS n FROM reviews WHERE status='pending' AND due_date BETWEEN ? AND ?",
  ).get(addDays(today, 1), addDays(today, 7)) as { n: number | bigint };
  const lowConfidence = db.prepare(
    `SELECT l.id,l.title,l.confidence,s.title AS section_title FROM lessons l
     JOIN playlists p ON p.id=l.playlist_id JOIN sections s ON s.id=p.section_id
     WHERE l.confidence <= 2 ORDER BY l.confidence,l.title LIMIT 10`,
  ).all() as Array<{ id: number; title: string; confidence: number; section_title: string }>;
  const action = db.prepare("SELECT value FROM app_state WHERE key='next_session'").get() as { value: string } | undefined;
  return {
    startDate, endDate, lessonsCompleted: Number(lessons.n), sessions: Number(session.count),
    studyMinutes: session.minutes === null ? null : Number(session.minutes),
    sectionsStudied: sections.map((row) => row.title), reviewsCompleted: Number(reviews.n),
    overdueReviews: Number(overdue.n), upcomingReviews: Number(upcoming.n),
    lowConfidenceLessons: lowConfidence.map((row) => ({ id: row.id, title: row.title, confidence: row.confidence, sectionTitle: row.section_title })),
    nextAction: action?.value ?? null,
  };
}
