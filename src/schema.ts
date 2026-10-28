/**
 * SQLite schema + migration runner.
 *
 * Works with any driver exposing exec() and prepare().get()/run()/all():
 * better-sqlite3 (use this in the Next.js app) and node:sqlite (used by the tests).
 *
 * Conventions
 * - Calendar days (completed_on, due_date, study_date, log_date) are TEXT 'YYYY-MM-DD'
 *   in local time, enforced by CHECK constraints. See dates.ts.
 * - created_at / updated_at are UTC timestamps for display and ordering only; no
 *   calendar logic reads them.
 * - History tables (reviews, study_sessions, notes, daily_log_lessons) reference
 *   lessons with ON DELETE RESTRICT: deleting a lesson that has history fails
 *   loudly instead of silently erasing it.
 */
import type { Db } from "./db.ts";

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

const DATE = (col: string) => `${col} GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'`;

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: "initial_schema",
    sql: `
CREATE TABLE sections (
  id         INTEGER PRIMARY KEY,
  position   INTEGER NOT NULL,
  code       TEXT,
  title      TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE playlists (
  id                  INTEGER PRIMARY KEY,
  section_id          INTEGER NOT NULL REFERENCES sections(id) ON DELETE CASCADE,
  position            INTEGER NOT NULL,
  title               TEXT NOT NULL,
  youtube_playlist_id TEXT,
  source_url          TEXT,
  created_at          TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX idx_playlists_youtube_id
  ON playlists(youtube_playlist_id) WHERE youtube_playlist_id IS NOT NULL;
CREATE INDEX idx_playlists_section ON playlists(section_id, position);

CREATE TABLE lessons (
  id                   INTEGER PRIMARY KEY,
  playlist_id          INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  position             INTEGER NOT NULL,
  title                TEXT NOT NULL,
  url                  TEXT,
  youtube_video_id     TEXT,
  duration_seconds     INTEGER CHECK (duration_seconds IS NULL OR duration_seconds >= 0),
  status               TEXT NOT NULL DEFAULT 'not_started'
                       CHECK (status IN ('not_started','in_progress','completed')),
  completed_on         TEXT CHECK (completed_on IS NULL OR ${DATE("completed_on")}),
  confidence           INTEGER CHECK (confidence IS NULL OR confidence BETWEEN 1 AND 5),
  coding_exercise_done INTEGER NOT NULL DEFAULT 0 CHECK (coding_exercise_done IN (0,1)),
  summary              TEXT,
  concepts             TEXT,
  doubts               TEXT,
  mistakes             TEXT,
  next_action          TEXT,
  last_active_at       TEXT,
  created_at           TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK ((status = 'completed') = (completed_on IS NOT NULL))
);
-- Re-importing a playlist upserts on this key, so user columns are never overwritten.
CREATE UNIQUE INDEX idx_lessons_video
  ON lessons(playlist_id, youtube_video_id) WHERE youtube_video_id IS NOT NULL;
CREATE INDEX idx_lessons_playlist ON lessons(playlist_id, position);
CREATE INDEX idx_lessons_status ON lessons(status);

CREATE TABLE study_sessions (
  id               INTEGER PRIMARY KEY,
  lesson_id        INTEGER NOT NULL REFERENCES lessons(id) ON DELETE RESTRICT,
  study_date       TEXT NOT NULL CHECK (${DATE("study_date")}),
  duration_minutes INTEGER CHECK (duration_minutes IS NULL OR duration_minutes >= 0),
  notes            TEXT,
  created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_sessions_date ON study_sessions(study_date);
CREATE INDEX idx_sessions_lesson ON study_sessions(lesson_id);

CREATE TABLE reviews (
  id               INTEGER PRIMARY KEY,
  lesson_id        INTEGER NOT NULL REFERENCES lessons(id) ON DELETE RESTRICT,
  kind             TEXT NOT NULL CHECK (kind IN ('first','second','third','followup')),
  due_date         TEXT NOT NULL CHECK (${DATE("due_date")}),
  status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','completed')),
  rating           TEXT CHECK (rating IS NULL OR rating IN ('forgot','difficult','remembered','easy')),
  completed_on     TEXT CHECK (completed_on IS NULL OR ${DATE("completed_on")}),
  notes            TEXT,
  source_review_id INTEGER REFERENCES reviews(id) ON DELETE RESTRICT,
  created_at       TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (
    (status = 'pending'   AND rating IS NULL     AND completed_on IS NULL) OR
    (status = 'completed' AND rating IS NOT NULL AND completed_on IS NOT NULL)
  ),
  CHECK ((kind = 'followup') = (source_review_id IS NOT NULL))
);
-- At most one first/second/third review per lesson, ever.
CREATE UNIQUE INDEX idx_reviews_initial_once
  ON reviews(lesson_id, kind) WHERE kind <> 'followup';
-- At most one follow-up per originating review.
CREATE UNIQUE INDEX idx_reviews_followup_once
  ON reviews(source_review_id) WHERE source_review_id IS NOT NULL;
CREATE INDEX idx_reviews_due ON reviews(status, due_date);

CREATE TABLE daily_logs (
  id                 INTEGER PRIMARY KEY,
  log_date           TEXT NOT NULL CHECK (${DATE("log_date")}),
  session_number     INTEGER NOT NULL DEFAULT 1 CHECK (session_number >= 1),
  studied            TEXT,
  concepts_learned   TEXT,
  understood_well    TEXT,
  confused_about     TEXT,
  coding_attempted   TEXT,
  mistakes           TEXT,
  to_revise          TEXT,
  next_action        TEXT,
  created_at         TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (log_date, session_number)
);

CREATE TABLE daily_log_lessons (
  log_id    INTEGER NOT NULL REFERENCES daily_logs(id) ON DELETE CASCADE,
  lesson_id INTEGER NOT NULL REFERENCES lessons(id) ON DELETE RESTRICT,
  PRIMARY KEY (log_id, lesson_id)
);

CREATE TABLE notes (
  id         INTEGER PRIMARY KEY,
  lesson_id  INTEGER REFERENCES lessons(id) ON DELETE RESTRICT,
  kind       TEXT NOT NULL DEFAULT 'note'
             CHECK (kind IN ('note','takeaway','snippet','mistake','question')),
  title      TEXT,
  body       TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_notes_lesson ON notes(lesson_id);

CREATE TABLE tags (
  id   INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE
);
CREATE TABLE note_tags (
  note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  tag_id  INTEGER NOT NULL REFERENCES tags(id)  ON DELETE CASCADE,
  PRIMARY KEY (note_id, tag_id)
);
CREATE TABLE note_links (
  note_id           INTEGER NOT NULL REFERENCES notes(id)   ON DELETE CASCADE,
  related_lesson_id INTEGER NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  PRIMARY KEY (note_id, related_lesson_id)
);

-- Small key/value store: last-session handoff, last active lesson, settings.
CREATE TABLE app_state (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`,
  },
  {
    version: 2,
    name: "study_playback_progress",
    sql: `
ALTER TABLE lessons ADD COLUMN playback_position_seconds INTEGER NOT NULL DEFAULT 0
  CHECK (playback_position_seconds >= 0);
ALTER TABLE lessons ADD COLUMN playback_revision INTEGER NOT NULL DEFAULT 0
  CHECK (playback_revision >= 0);
ALTER TABLE notes ADD COLUMN revision INTEGER NOT NULL DEFAULT 0
  CHECK (revision >= 0);
`,
  },
];

export const LATEST_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;

export interface MigrationResult {
  from: number;
  to: number;
  applied: string[];
}

function currentVersion(db: Db): number {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  return row.user_version;
}

/**
 * Brings the database up to date. Each migration runs in its own transaction, so
 * a failure leaves the database at the last good version. Refuses to touch a
 * database written by a newer version of the app rather than risk corrupting it.
 */
export function runMigrations(db: Db, migrations: Migration[] = MIGRATIONS): MigrationResult {
  db.exec("PRAGMA foreign_keys = ON");
  const from = currentVersion(db);
  const latest = migrations.length ? migrations[migrations.length - 1].version : 0;
  if (from > latest) {
    throw new Error(
      `Database schema is version ${from} but this app only understands up to ${latest}. ` +
        `Update DecodeBrain instead of opening this file with an older build.`,
    );
  }

  const applied: string[] = [];
  for (const m of migrations) {
    if (m.version <= from) continue;
    db.exec("BEGIN");
    try {
      db.exec(m.sql);
      db.exec(`PRAGMA user_version = ${m.version}`);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw new Error(`Migration ${m.version} (${m.name}) failed: ${(err as Error).message}`);
    }
    applied.push(m.name);
  }
  return { from, to: currentVersion(db), applied };
}
