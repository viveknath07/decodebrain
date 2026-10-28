# DecodeBrain project handoff

Updated: 2026-10-28

## What is present

- The core archive has already been extracted into this repository. No `decodebrain-core.zip` is present in the project directory.
- `src/` and `tests/` contain the existing core and are preserved as-is.
- `src/schema.ts` defines two forward-only SQLite migrations and 12 tables: sections, playlists, lessons, study_sessions, reviews, daily_logs, daily_log_lessons, notes, tags, note_tags, note_links and app_state. Migration 2 adds lesson playback position/revision and optimistic note revisions without removing stored data.
- `src/reviews.ts` and `src/reviewRepo.ts` implement initial +1/+7/+30 day reviews, rating-based follow-ups, idempotent lesson completion and queue buckets.
- `src/seed.ts` adds 18 curriculum sections without inventing playlists or lessons.
- SQLite is abstracted through `src/db.ts`. The app and tests use Node's built-in `node:sqlite` (Node >=22.18); database access stays on the Node.js server.
- Runtime observed: Node v24.11.0, npm 11.6.1. This satisfies the core's Node >=22.18 constraint.

## Initial baseline

- `npm test`: passed, 43 tests.
- At handoff start, `npm run typecheck` could not run because dependencies were absent. Next.js and TypeScript dependencies have now been installed and recorded in `package-lock.json`.
- At handoff start, there was no Next.js app. The App Router UI, API, scripts, and responsive styling have now been added.

## Data safety and integration notes

- Keep SQLite access server-side. Node's `node:sqlite` is available at the observed runtime and matches the core's small synchronous `Db` interface, avoiding a native add-on build dependency.
- Initialize the DB by enabling foreign keys, running `runMigrations`, then `seedCourseSections`.
- Lesson import conflicts must update metadata only (title, URL, position, duration), preserving user progress and notes.
- Calendar logic must use `toLocalDate()` and the `YYYY-MM-DD` helpers, never UTC ISO slicing.
- Avoid deletes of rows that carry user history; the schema's RESTRICT constraints are intentional.

## Current implementation status

- Primary navigation is Dashboard, Course, Revision, Journal and Settings. The Knowledge Base destination is removed; note and snippet records remain in SQLite and appear with their lessons.
- Dashboard prioritizes the current lesson and saved next action, Continue Learning, today's lesson/session counts and a short due-review preview. A collapsible Monday–Sunday summary uses local calendar dates.
- Course sections and playlists are collapsible. Lessons open a dedicated `/study/[lessonId]` Study Mode page using the official YouTube IFrame Player API and imported video ID/title. The page shows playlist/section, supports embedded playback, resume position, local fallback, ordered lesson navigation, manual completion, timestamped notes, concepts, code and questions.
- Playback position persists to `lessons.playback_position_seconds` with an optimistic `playback_revision`; it saves every eight seconds while playing, on pause/end, and best-effort on page hide or lesson navigation. A local draft supports retry after a failed request. Playback position is separate from completion and does not schedule reviews.
- Dedicated Study Mode note fields use the existing `notes` table with stable field titles and a `revision` compare-and-save guard. Legacy lesson notes and snippets remain visible and unchanged.
- Session duration is entered manually and saved to the existing `study_sessions` table. There is no running timer or separate active-session state.
- Journal entries remain optional and associate with the active lesson when available. Saving a next action updates existing lesson and app state fields for later continuation.
- Revision uses the existing core scheduler and records; due items support recall, note reveal, ratings, optional review notes and continuing through the queue. A review repository query includes lesson, playlist and section context.
- Settings retains CSV/YouTube import and JSON backup/restore. Import and restore data protections are unchanged.

Weekly calculations and session wrap-up use existing tables and fields. Backup export now emits schema version 2 and restore accepts both version 1 backups (new columns use safe defaults) and version 2.

## Verification

- `npm test`: 57 passed, including YouTube ID validation, playback restore/save, delayed and failed requests, per-lesson isolation, note revision conflicts and migration preservation.
- `npm run test:tz`: 57 passed in UTC, Asia/Kolkata, America/Los_Angeles and Pacific/Auckland.
- `npm run typecheck`: passed after Study Mode integration.
- `npm run build`: passed with Next.js 16.4.3; `/study/[lessonId]` is generated as a dynamic route.
- Production API workflow smoke check on `/tmp/decodebrain-final-e2e.sqlite`: completed lessons and created initial reviews; saved a lesson snippet and confidence rating; recorded a 25-minute lesson-linked journal/session entry and next action; restarted the app and confirmed those records persisted; completed a review and confirmed the queue exposed the next due item; rated Forgot and verified a linked +1-day follow-up. The project's default `data/decodebrain.sqlite` was not used for these writes.
- `npm run lint` is unavailable because the project has no lint script or configured linter.
- `yt-dlp` is not installed on the host, so the YouTube fetch path was not tested against YouTube. CSV import remains available.

## Known limits

- Real YouTube playback and desktop/mobile browser rendering were not exercised in this pass; the player API behavior is covered with a mocked player and production compilation. Embedded playback can still be blocked by a video's privacy, availability, region or owner embed settings. The page keeps local notes available and offers the original YouTube link as a fallback.
- The direct YouTube metadata import requires optional local `yt-dlp`; CSV import does not.
- New weekly queries and local-week boundaries have dedicated tests. The production API smoke test used an isolated temporary database.
