import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/schema.ts";
import { seedCourseSections } from "../src/seed.ts";
import type { Db } from "../src/db.ts";
import { getWeeklySummary } from "../src/weekly.ts";

function setup() {
  const raw = new DatabaseSync(":memory:");
  const db = raw as unknown as Db;
  runMigrations(db); seedCourseSections(db);
  const section = db.prepare("SELECT id FROM sections WHERE code='01'").get() as {id:number};
  const playlistId = Number((db.prepare("INSERT INTO playlists(section_id,position,title) VALUES(?,0,'Python')").run(section.id) as {lastInsertRowid:number|bigint}).lastInsertRowid);
  const lessonId = Number((db.prepare("INSERT INTO lessons(playlist_id,position,title) VALUES(?,0,'Functions')").run(playlistId) as {lastInsertRowid:number|bigint}).lastInsertRowid);
  return { raw, db, lessonId };
}

test("weekly summary uses the local Monday-Sunday date range and saved activity", () => {
  const { raw, db, lessonId } = setup();
  try {
    db.prepare("UPDATE lessons SET status='completed',completed_on='2026-11-03',confidence=2 WHERE id=?").run(lessonId);
    db.prepare("INSERT INTO study_sessions(lesson_id,study_date,duration_minutes) VALUES(?,'2026-11-03',35)").run(lessonId);
    db.prepare("INSERT INTO reviews(lesson_id,kind,due_date,status,rating,completed_on) VALUES(?,'first','2026-11-03','completed','easy','2026-11-04')").run(lessonId);
    db.prepare("INSERT INTO reviews(lesson_id,kind,due_date) VALUES(?,'second','2026-10-30')").run(lessonId);
    db.prepare("INSERT INTO reviews(lesson_id,kind,due_date) VALUES(?,'third','2026-11-07')").run(lessonId);
    db.prepare("INSERT INTO app_state(key,value) VALUES('next_session','Revisit function arguments')").run();
    assert.deepEqual(getWeeklySummary(db, "2026-11-04"), {
      startDate:"2026-11-02", endDate:"2026-11-08", lessonsCompleted:1, sessions:1,
      studyMinutes:35, sectionsStudied:["Python"].map(()=>"Core Python - Basic to Advanced"),
      reviewsCompleted:1, overdueReviews:1, upcomingReviews:1,
      lowConfidenceLessons:[{id:lessonId,title:"Functions",confidence:2,sectionTitle:"Core Python - Basic to Advanced"}],
      nextAction:"Revisit function arguments",
    });
  } finally { raw.close(); }
});

test("weekly summary distinguishes no recorded duration from zero minutes and handles Sunday", () => {
  const { raw, db, lessonId } = setup();
  try {
    db.prepare("INSERT INTO study_sessions(lesson_id,study_date,duration_minutes) VALUES(?,'2026-11-08',NULL)").run(lessonId);
    const summary = getWeeklySummary(db, "2026-11-08");
    assert.equal(summary.startDate, "2026-11-02");
    assert.equal(summary.endDate, "2026-11-08");
    assert.equal(summary.sessions, 1);
    assert.equal(summary.studyMinutes, null);
    assert.deepEqual(summary.sectionsStudied, ["Core Python - Basic to Advanced"]);
  } finally { raw.close(); }
});
