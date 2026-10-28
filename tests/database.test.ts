import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LATEST_VERSION, MIGRATIONS, runMigrations } from "../src/schema.ts";
import type { Migration } from "../src/schema.ts";
import { SECTIONS, seedCourseSections } from "../src/seed.ts";
import { completeReviewInDb, getReviewBuckets, markLessonCompleted } from "../src/reviewRepo.ts";
import type { Db } from "../src/db.ts";

const CONSTRAINT = /constraint|FOREIGN KEY/i;

function freshDb(): { raw: DatabaseSync; db: Db } {
  const raw = new DatabaseSync(":memory:");
  const db = raw as unknown as Db;
  runMigrations(db);
  return { raw, db };
}

/** One section's playlist with three lessons. Returns their ids. */
function withLessons(db: Db): { playlistId: number; lessonIds: number[] } {
  seedCourseSections(db);
  const section = db.prepare("SELECT id FROM sections WHERE code = '01'").get() as { id: number };
  const p = db
    .prepare("INSERT INTO playlists (section_id, position, title, youtube_playlist_id) VALUES (?, 0, 'Python', 'PL1')")
    .run(section.id) as { lastInsertRowid: number };
  const playlistId = Number(p.lastInsertRowid);
  const lessonIds = ["vidA", "vidB", "vidC"].map((v, i) => {
    const r = db
      .prepare("INSERT INTO lessons (playlist_id, position, title, youtube_video_id) VALUES (?, ?, ?, ?)")
      .run(playlistId, i, `Lesson ${v}`, v) as { lastInsertRowid: number };
    return Number(r.lastInsertRowid);
  });
  return { playlistId, lessonIds };
}

const count = (db: Db, sql: string, ...p: unknown[]): number =>
  Number((db.prepare(sql).get(...p) as { n: number | bigint }).n);

test("migrations apply once and are idempotent", () => {
  const raw = new DatabaseSync(":memory:");
  const db = raw as unknown as Db;
  const first = runMigrations(db);
  assert.equal(first.from, 0);
  assert.equal(first.to, LATEST_VERSION);
  assert.deepEqual(first.applied, ["initial_schema", "study_playback_progress"]);
  const second = runMigrations(db);
  assert.deepEqual(second.applied, []);
  assert.equal(second.to, LATEST_VERSION);
});

test("playback migration preserves lesson, note and completion history", () => {
  const raw = new DatabaseSync(":memory:");
  const db = raw as unknown as Db;
  runMigrations(db, MIGRATIONS.slice(0, 1));
  seedCourseSections(db);
  const { lessonIds } = withLessons(db);
  const lessonId = lessonIds[0]!;
  db.prepare("UPDATE lessons SET status='completed',completed_on='2026-10-27' WHERE id=?").run(lessonId);
  db.prepare("INSERT INTO notes(lesson_id,kind,body) VALUES(?,'snippet','keep this code')").run(lessonId);
  db.prepare("INSERT INTO reviews(lesson_id,kind,due_date) VALUES(?,'first','2026-10-28')").run(lessonId);
  runMigrations(db);
  const lesson = { ...(db.prepare("SELECT status,completed_on,playback_position_seconds,playback_revision FROM lessons WHERE id=?").get(lessonId) as Record<string,unknown>) };
  assert.deepEqual(lesson,{status:"completed",completed_on:"2026-10-27",playback_position_seconds:0,playback_revision:0});
  assert.equal((db.prepare("SELECT body FROM notes WHERE lesson_id=?").get(lessonId) as {body:string}).body,"keep this code");
  assert.equal(count(db,"SELECT COUNT(*) AS n FROM reviews WHERE lesson_id=?",lessonId),1);
  assert.equal((db.prepare("SELECT revision FROM notes WHERE lesson_id=?").get(lessonId) as {revision:number}).revision,0);
});

test("a database from a newer app version is refused, not modified", () => {
  const raw = new DatabaseSync(":memory:");
  raw.exec(`PRAGMA user_version = ${LATEST_VERSION + 5}`);
  assert.throws(() => runMigrations(raw as unknown as Db), /only understands up to/);
});

test("a failing migration rolls back completely and leaves the version unchanged", () => {
  const raw = new DatabaseSync(":memory:");
  const db = raw as unknown as Db;
  const bad: Migration[] = [
    { version: 1, name: "ok", sql: "CREATE TABLE a (id INTEGER);" },
    { version: 2, name: "broken", sql: "CREATE TABLE b (id INTEGER); CREATE TABLE a (id INTEGER);" },
  ];
  assert.throws(() => runMigrations(db, bad), /Migration 2 \(broken\) failed/);
  assert.equal((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, 1);
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((t) => t.name);
  assert.ok(tables.includes("a"));
  assert.ok(!tables.includes("b"), "table b from the failed migration must be rolled back");
});

test("seed creates all 18 sections (00-17) once, in order, with no invented lessons", () => {
  const { db } = freshDb();
  assert.equal(seedCourseSections(db), SECTIONS.length);
  assert.equal(seedCourseSections(db), 0);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM sections"), 18);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM playlists"), 0);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM lessons"), 0);
  const first = db.prepare("SELECT code, title FROM sections ORDER BY position LIMIT 1").get() as { code: string; title: string };
  assert.equal(first.code, "00");
  assert.equal(first.title, "Getting Started");
});

test("foreign keys are enforced", () => {
  const { db } = freshDb();
  assert.throws(
    () => db.prepare("INSERT INTO lessons (playlist_id, position, title) VALUES (999, 0, 'orphan')").run(),
    CONSTRAINT,
  );
});

test("the same video cannot be imported twice into a playlist, but manual lessons are unrestricted", () => {
  const { db } = freshDb();
  const { playlistId } = withLessons(db);
  assert.throws(
    () => db.prepare("INSERT INTO lessons (playlist_id, position, title, youtube_video_id) VALUES (?, 9, 'dup', 'vidA')").run(playlistId),
    CONSTRAINT,
  );
  const add = () => db.prepare("INSERT INTO lessons (playlist_id, position, title) VALUES (?, 9, 'manual')").run(playlistId);
  add();
  add(); // several manual lessons (no video id) are fine
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM lessons WHERE youtube_video_id IS NULL"), 2);
});

test("re-import upsert keeps notes and progress", () => {
  const { db } = freshDb();
  const { playlistId, lessonIds } = withLessons(db);
  markLessonCompleted(db, lessonIds[0], "2026-10-28", "key takeaway");
  db.prepare("UPDATE lessons SET concepts = 'closures' WHERE id = ?").run(lessonIds[0]);

  // What the importer will do: update only metadata columns on conflict.
  db.prepare(
    `INSERT INTO lessons (playlist_id, position, title, youtube_video_id, url)
     VALUES (?, 0, 'Lesson vidA (renamed on YouTube)', 'vidA', 'https://youtu.be/vidA')
     ON CONFLICT (playlist_id, youtube_video_id) WHERE youtube_video_id IS NOT NULL
     DO UPDATE SET title = excluded.title, url = excluded.url, position = excluded.position`,
  ).run(playlistId);

  const row = db.prepare("SELECT * FROM lessons WHERE id = ?").get(lessonIds[0]) as Record<string, unknown>;
  assert.equal(row.title, "Lesson vidA (renamed on YouTube)");
  assert.equal(row.status, "completed");
  assert.equal(row.completed_on, "2026-10-28");
  assert.equal(row.summary, "key takeaway");
  assert.equal(row.concepts, "closures");
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM lessons"), 3);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM reviews"), 3);
});

test("a completed lesson must have a completion date and vice versa", () => {
  const { db } = freshDb();
  const { lessonIds } = withLessons(db);
  assert.throws(() => db.prepare("UPDATE lessons SET status = 'completed' WHERE id = ?").run(lessonIds[0]), CONSTRAINT);
  assert.throws(() => db.prepare("UPDATE lessons SET completed_on = '2026-10-28' WHERE id = ?").run(lessonIds[0]), CONSTRAINT);
  assert.throws(() => db.prepare("UPDATE lessons SET completed_on = '28/10/2026', status = 'completed' WHERE id = ?").run(lessonIds[0]), CONSTRAINT);
});

test("markLessonCompleted creates exactly three reviews, once", () => {
  const { db } = freshDb();
  const { lessonIds } = withLessons(db);
  assert.deepEqual(markLessonCompleted(db, lessonIds[0], "2026-10-28"), { createdReviews: 3 });
  assert.deepEqual(markLessonCompleted(db, lessonIds[0], "2026-10-30"), { createdReviews: 0 });
  const due = (db.prepare("SELECT kind, due_date FROM reviews WHERE lesson_id = ? ORDER BY due_date").all(lessonIds[0]) as { kind: string; due_date: string }[]).map(
    (r) => `${r.kind}:${r.due_date}`,
  );
  assert.deepEqual(due, ["first:2026-10-29", "second:2026-11-04", "third:2026-11-27"]);
});

test("skipping the takeaway keeps an existing summary", () => {
  const { db } = freshDb();
  const { lessonIds } = withLessons(db);
  markLessonCompleted(db, lessonIds[0], "2026-10-28", "  first summary  ");
  markLessonCompleted(db, lessonIds[0], "2026-10-29", "   ");
  const row = db.prepare("SELECT summary, completed_on FROM lessons WHERE id = ?").get(lessonIds[0]) as { summary: string; completed_on: string };
  assert.equal(row.summary, "first summary");
  assert.equal(row.completed_on, "2026-10-29");
});

test("completing a lesson that does not exist changes nothing", () => {
  const { db } = freshDb();
  withLessons(db);
  assert.throws(() => markLessonCompleted(db, 9999, "2026-10-28"), /does not exist/);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM reviews"), 0);
});

test("Forgot adds a next-day follow-up; completing again is rejected and adds nothing", () => {
  const { db } = freshDb();
  const { lessonIds } = withLessons(db);
  markLessonCompleted(db, lessonIds[0], "2026-10-28");
  const first = db.prepare("SELECT id FROM reviews WHERE kind = 'first'").get() as { id: number };

  const { followUpId } = completeReviewInDb(db, first.id, { rating: "forgot", completedOn: "2026-10-29", notes: "blanked on decorators" });
  assert.ok(followUpId);
  const fu = db.prepare("SELECT * FROM reviews WHERE id = ?").get(followUpId) as Record<string, unknown>;
  assert.equal(fu.kind, "followup");
  assert.equal(fu.due_date, "2026-10-30");
  assert.equal(fu.source_review_id, first.id);

  assert.throws(() => completeReviewInDb(db, first.id, { rating: "forgot", completedOn: "2026-10-29" }), /already completed/);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM reviews"), 4); // 3 original + exactly 1 follow-up
  const original = db.prepare("SELECT status, rating, notes FROM reviews WHERE id = ?").get(first.id) as Record<string, string>;
  assert.equal(original.status, "completed");
  assert.equal(original.rating, "forgot");
  assert.equal(original.notes, "blanked on decorators");
  // The other two original reviews keep their dates.
  const dates = (db.prepare("SELECT due_date FROM reviews WHERE kind IN ('second','third') ORDER BY due_date").all() as { due_date: string }[]).map((r) => r.due_date);
  assert.deepEqual(dates, ["2026-11-04", "2026-11-27"]);
});

test("Difficult adds a follow-up three days out; Remembered and Easy add none", () => {
  const { db } = freshDb();
  const { lessonIds } = withLessons(db);
  markLessonCompleted(db, lessonIds[0], "2026-10-28");
  const ids = (db.prepare("SELECT id FROM reviews ORDER BY due_date").all() as { id: number }[]).map((r) => r.id);

  completeReviewInDb(db, ids[0], { rating: "difficult", completedOn: "2026-10-29" });
  const fu = db.prepare("SELECT due_date FROM reviews WHERE kind = 'followup'").get() as { due_date: string };
  assert.equal(fu.due_date, "2026-11-01");

  completeReviewInDb(db, ids[1], { rating: "remembered", completedOn: "2026-11-04" });
  completeReviewInDb(db, ids[2], { rating: "easy", completedOn: "2026-11-27" });
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM reviews WHERE kind = 'followup'"), 1);
});

test("the database itself blocks duplicate initial reviews and duplicate follow-ups", () => {
  const { db } = freshDb();
  const { lessonIds } = withLessons(db);
  markLessonCompleted(db, lessonIds[0], "2026-10-28");
  assert.throws(
    () => db.prepare("INSERT INTO reviews (lesson_id, kind, due_date) VALUES (?, 'first', '2026-12-01')").run(lessonIds[0]),
    CONSTRAINT,
  );
  const first = db.prepare("SELECT id FROM reviews WHERE kind = 'first'").get() as { id: number };
  const addFollowUp = () =>
    db.prepare("INSERT INTO reviews (lesson_id, kind, due_date, source_review_id) VALUES (?, 'followup', '2026-12-01', ?)").run(lessonIds[0], first.id);
  addFollowUp();
  assert.throws(addFollowUp, CONSTRAINT);
  assert.throws(
    () => db.prepare("INSERT INTO reviews (lesson_id, kind, due_date) VALUES (?, 'followup', '2026-12-01')").run(lessonIds[1]),
    CONSTRAINT,
  ); // a follow-up must name its source
});

test("review rows reject malformed dates and half-completed states", () => {
  const { db } = freshDb();
  const { lessonIds } = withLessons(db);
  assert.throws(() => db.prepare("INSERT INTO reviews (lesson_id, kind, due_date) VALUES (?, 'first', '2026-10-28T00:00')").run(lessonIds[0]), CONSTRAINT);
  assert.throws(() => db.prepare("INSERT INTO reviews (lesson_id, kind, due_date, status) VALUES (?, 'first', '2026-10-29', 'completed')").run(lessonIds[0]), CONSTRAINT);
  assert.throws(() => db.prepare("INSERT INTO reviews (lesson_id, kind, due_date, rating) VALUES (?, 'first', '2026-10-29', 'easy')").run(lessonIds[0]), CONSTRAINT);
});

test("lessons with history cannot be deleted; deleting a parent fails whole, with nothing removed", () => {
  const { db } = freshDb();
  const { playlistId, lessonIds } = withLessons(db);
  markLessonCompleted(db, lessonIds[0], "2026-10-28");
  assert.throws(() => db.prepare("DELETE FROM lessons WHERE id = ?").run(lessonIds[0]), CONSTRAINT);
  assert.throws(() => db.prepare("DELETE FROM playlists WHERE id = ?").run(playlistId), CONSTRAINT);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM lessons"), 3); // nothing was silently removed
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM reviews"), 3);

  db.prepare("DELETE FROM lessons WHERE id = ?").run(lessonIds[2]); // no history: allowed
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM lessons"), 2);
});

test("notes block lesson deletion; deleting a note cleans up its tags and links", () => {
  const { db } = freshDb();
  const { lessonIds } = withLessons(db);
  const n = db.prepare("INSERT INTO notes (lesson_id, kind, body) VALUES (?, 'takeaway', 'GIL basics')").run(lessonIds[1]) as { lastInsertRowid: number };
  const noteId = Number(n.lastInsertRowid);
  db.prepare("INSERT INTO tags (name) VALUES ('Python')").run();
  const tag = db.prepare("SELECT id FROM tags WHERE name = 'python'").get() as { id: number }; // NOCASE
  db.prepare("INSERT INTO note_tags (note_id, tag_id) VALUES (?, ?)").run(noteId, tag.id);
  db.prepare("INSERT INTO note_links (note_id, related_lesson_id) VALUES (?, ?)").run(noteId, lessonIds[2]);

  assert.throws(() => db.prepare("DELETE FROM lessons WHERE id = ?").run(lessonIds[1]), CONSTRAINT);
  assert.throws(() => db.prepare("INSERT INTO tags (name) VALUES ('PYTHON')").run(), CONSTRAINT); // tags unique ignoring case

  db.prepare("DELETE FROM notes WHERE id = ?").run(noteId);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM note_tags"), 0);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM note_links"), 0);
});

test("multiple study sessions per day are allowed in the journal, numbered uniquely", () => {
  const { db } = freshDb();
  const add = (n: number) => db.prepare("INSERT INTO daily_logs (log_date, session_number, next_action) VALUES ('2026-10-28', ?, 'resume ch 4')").run(n);
  add(1);
  add(2);
  assert.throws(() => add(2), CONSTRAINT);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM daily_logs WHERE log_date = '2026-10-28'"), 2);
});

test("revision queue buckets come from the database", () => {
  const { db } = freshDb();
  const { lessonIds } = withLessons(db);
  markLessonCompleted(db, lessonIds[0], "2026-10-20"); // due 10-21, 10-27, 11-19
  markLessonCompleted(db, lessonIds[1], "2026-10-27"); // due 10-28, 11-03, 11-26

  const b = getReviewBuckets(db, "2026-10-28");
  assert.deepEqual(b.overdue.map((r) => r.dueDate), ["2026-10-21", "2026-10-27"]);
  assert.deepEqual(b.dueToday.map((r) => [r.dueDate, r.lessonTitle]), [["2026-10-28", "Lesson vidB"]]);
  assert.deepEqual([b.dueToday[0]?.playlistTitle, b.dueToday[0]?.sectionTitle], ["Python", "Core Python - Basic to Advanced"]);
  assert.deepEqual(b.upcoming.map((r) => r.dueDate), ["2026-11-03"]);
  assert.equal(b.completed.length, 0);

  const overdue = b.overdue[0];
  completeReviewInDb(db, overdue.id, { rating: "remembered", completedOn: "2026-10-28" });
  const after = getReviewBuckets(db, "2026-10-28");
  assert.equal(after.overdue.length, 1);
  assert.equal(after.completed.length, 1);
});

test("data survives closing and reopening the database file", () => {
  const dir = mkdtempSync(join(tmpdir(), "decodebrain-"));
  const file = join(dir, "test.db");
  try {
    const a = new DatabaseSync(file);
    const dbA = a as unknown as Db;
    runMigrations(dbA);
    const { lessonIds } = withLessons(dbA);
    markLessonCompleted(dbA, lessonIds[0], "2026-10-28", "persist me");
    a.close();

    const b = new DatabaseSync(file);
    const dbB = b as unknown as Db;
    const result = runMigrations(dbB); // startup path: must be a no-op on an existing file
    assert.deepEqual(result.applied, []);
    seedCourseSections(dbB); // also a no-op
    assert.equal(count(dbB, "SELECT COUNT(*) AS n FROM sections"), 18);
    assert.equal(count(dbB, "SELECT COUNT(*) AS n FROM reviews"), 3);
    const lesson = dbB.prepare("SELECT status, summary FROM lessons WHERE id = ?").get(lessonIds[0]) as { status: string; summary: string };
    assert.equal(lesson.status, "completed");
    assert.equal(lesson.summary, "persist me");
    b.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
