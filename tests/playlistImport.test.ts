import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/schema.ts";
import { seedCourseSections } from "../src/seed.ts";
import type { Db } from "../src/db.ts";
import { importPlaylist, parseYtDlpPlaylist } from "../src/playlistImport.ts";

function database() {
  const db = new DatabaseSync(":memory:"); db.exec("PRAGMA foreign_keys=ON");
  runMigrations(db as unknown as Db); seedCourseSections(db as unknown as Db);
  return db as unknown as DatabaseSync & Db;
}

test("parses actual yt-dlp playlist metadata and inserts ordered lessons with titles, URLs and durations", () => {
  const db = database();
  const parsed = parseYtDlpPlaylist(JSON.stringify({ id: "PLfixture", title: "Python playlist", entries: [
    { id: "video-one", title: "Variables and Values", webpage_url: "https://www.youtube.com/watch?v=video-one", duration: 321 },
    { id: "video-two", title: "Functions", url: "https://www.youtube.com/watch?v=video-two", duration: 600 },
  ] }));
  const result = importPlaylist(db, { sectionId: 2, playlistId: parsed.id, sourceUrl: "https://www.youtube.com/playlist?list=PLfixture", title: parsed.title, entries: parsed.entries, failed: parsed.failed });
  assert.equal(result.added, 2);
  assert.deepEqual(db.prepare("SELECT position,title,youtube_video_id,url,duration_seconds,status FROM lessons ORDER BY position").all().map((row) => ({ ...row })), [
    { position: 0, title: "Variables and Values", youtube_video_id: "video-one", url: "https://www.youtube.com/watch?v=video-one", duration_seconds: 321, status: "not_started" },
    { position: 1, title: "Functions", youtube_video_id: "video-two", url: "https://www.youtube.com/watch?v=video-two", duration_seconds: 600, status: "not_started" },
  ]);
  db.close();
});

test("reuses the existing playlist by source URL and re-import preserves learning data", () => {
  const db = database();
  const playlist = db.prepare("INSERT INTO playlists(section_id,position,title,source_url) VALUES(2,0,'python','https://youtube.com/playlist?list=PLfixture')").run() as { lastInsertRowid: number | bigint };
  const result = importPlaylist(db, { sectionId: 2, playlistId: "PLfixture", sourceUrl: "https://www.youtube.com/playlist?list=PLfixture", title: "Python playlist", entries: [{ id: "video-one", title: "Updated title", url: "https://www.youtube.com/watch?v=video-one", duration: 99 }] });
  assert.equal(result.playlistId, Number(playlist.lastInsertRowid));
  assert.equal(result.added, 1);
  const lessonId = Number((db.prepare("SELECT id FROM lessons").get() as { id: number }).id);
  db.prepare("UPDATE lessons SET status='completed',completed_on='2026-10-28',summary='keep this' WHERE id=?").run(lessonId);
  db.prepare("INSERT INTO notes(lesson_id,kind,body) VALUES(?,'note','keep note')").run(lessonId);
  db.prepare("INSERT INTO study_sessions(lesson_id,study_date,notes) VALUES(?,'2026-10-28','keep session')").run(lessonId);
  db.prepare("INSERT INTO reviews(lesson_id,kind,due_date) VALUES(?,'first','2026-10-29')").run(lessonId);
  importPlaylist(db, { sectionId: 2, playlistId: "PLfixture", sourceUrl: "https://www.youtube.com/playlist?list=PLfixture", title: "Python playlist", entries: [{ id: "video-one", title: "Corrected metadata", url: "https://www.youtube.com/watch?v=video-one", duration: 120 }] });
  assert.deepEqual({ ...db.prepare("SELECT title,status,completed_on,summary FROM lessons WHERE id=?").get(lessonId) }, { title: "Corrected metadata", status: "completed", completed_on: "2026-10-28", summary: "keep this" });
  assert.equal(db.prepare("SELECT count(*) n FROM playlists").get()?.n, 1);
  assert.equal(db.prepare("SELECT count(*) n FROM notes WHERE lesson_id=?").get(lessonId)?.n, 1);
  assert.equal(db.prepare("SELECT count(*) n FROM study_sessions WHERE lesson_id=?").get(lessonId)?.n, 1);
  assert.equal(db.prepare("SELECT count(*) n FROM reviews WHERE lesson_id=?").get(lessonId)?.n, 1);
  db.close();
});

test("metadata with missing title or video ID is reported as a failure, never assigned a fake title", () => {
  const parsed = parseYtDlpPlaylist(JSON.stringify({ id: "PLfixture", title: "Playlist", entries: [
    { id: "video-one", title: "Real title" }, { id: "video-two" }, { title: "No ID" },
  ] }));
  assert.equal(parsed.entries.length, 1);
  assert.equal(parsed.failed, 2);
  assert.equal(parsed.entries[0].title, "Real title");
  assert.equal(parsed.entries[0].url, "https://www.youtube.com/watch?v=video-one");
});
