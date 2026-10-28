# DecodeBrain core reference

This file documents the original learning and review core. The current Next.js app and run/import/backup instructions are in [README.md](README.md); verified project status is in [PROJECT_STATUS.md](PROJECT_STATUS.md).

## What's here

| File | Purpose |
|---|---|
| `src/dates.ts` | Local calendar dates as `YYYY-MM-DD` strings. No UTC/timezone/DST shifts. |
| `src/reviews.ts` | Pure spaced-repetition rules: +1/+7/+30 days, Forgot (+1), Difficult (+3), dedupe, queue buckets. |
| `src/schema.ts` | SQLite schema + migration runner (`PRAGMA user_version`, one transaction per migration). |
| `src/seed.ts` | Idempotent seeding of the 18 sections (00-17). No playlists or lessons invented. |
| `src/db.ts` | Tiny driver interface + `withTransaction`. |
| `src/reviewRepo.ts` | `markLessonCompleted`, `completeReviewInDb`, `getReviewBuckets` (transactional). |
| `tests/*.test.ts` | 43 tests: pure logic, plus a real SQLite database. |

## Run the tests

Needs Node >= 22.18 (runs TypeScript directly; uses the built-in `node:sqlite` for tests).

    npm test          # once
    npm run test:tz   # same suite under UTC, Asia/Kolkata, America/Los_Angeles, Pacific/Auckland

## App integration

- The current app uses Node's built-in `node:sqlite`; keep DB code server-side only and use Node.js runtime on routes that touch it.
- On startup: `runMigrations(db)` then `seedCourseSections(db)`. Both are safe to repeat.
- Always get "today" from `toLocalDate()` on the machine running the app; never `toISOString().slice(0, 10)`.
- The importer should upsert lessons with `ON CONFLICT (playlist_id, youtube_video_id) DO UPDATE SET title, url, position, duration_seconds`
  only, so notes, status and reviews are untouched (a test shows this exact statement).

## Design decisions worth knowing

- Follow-ups count from the day you did the review, not the day it was due.
- A follow-up that is itself rated Forgot/Difficult chains one more follow-up (each keyed to its own source).
- "Upcoming this week" = due tomorrow through today + 7 days.
- Lessons with notes, sessions, reviews or log entries cannot be deleted (RESTRICT), so nothing vanishes silently. The UI should offer "archive" or an explicit confirmation flow instead.
- Initial reviews are created only on a lesson's first completion; un-completing and re-completing creates none.
