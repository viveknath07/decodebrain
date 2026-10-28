# DecodeBrain

A local-first study tracker for the Decode-AiML YouTube curriculum. Lessons, notes, reviews, study sessions, journal entries and settings live in a local SQLite database.

## Run locally

Requires Node >=22.18.

```sh
npm install
npm run dev
```

Open http://localhost:3000. The app creates `data/decodebrain.sqlite` on first start and seeds only the 18 curriculum sections. It does not invent lessons. The main workflow is Dashboard → Course / Revision → Study Mode; lesson notes and playback position stay with each lesson.

For a production run:

```sh
npm run build
npm start
```

## Import your curriculum

- In **Settings**, choose a curriculum section and import a CSV with a `title` column. Optional columns are `url`, `video_id`, and `duration_seconds`.
- For direct YouTube playlist metadata, install `yt-dlp` with `brew install yt-dlp`, then paste the playlist URL in Settings. CSV import works without yt-dlp.
- Re-import updates video title, URL, position and duration. It preserves status, notes, reviews, and completion dates.

## Study and weekly review

Open any Course lesson or Continue Learning to enter its dedicated Study Mode page. When a lesson has a valid YouTube video ID, the official YouTube IFrame Player API embeds the video. Playback position is saved to SQLite periodically and on pause/end, with a best-effort browser-hide save and a local retry draft for network failures. Lesson notes, concepts, code and questions autosave to the existing notes table. Playback position never marks a lesson complete; completion still uses DecodeBrain's existing scheduler workflow.

Some videos cannot be embedded because of owner settings, privacy, availability or regional restrictions. DecodeBrain displays a local fallback with notes intact and an optional link to the original video. YouTube controls, branding and ads remain subject to YouTube's player behavior.

Session duration remains explicitly recorded in the Journal; there is no background study timer. The dashboard shows a collapsible weekly summary derived from saved lesson, session and review dates.

## Back up

Use **Settings → Download JSON backup**. Restore validates the backup and asks for confirmation because it replaces the current database.

## Tests and checks

```sh
npm test
npm run test:tz
npm run typecheck
npm run build
```

The original core tests use Node's built-in SQLite engine. The app also uses Node's built-in `node:sqlite`, avoiding a native SQLite add-on dependency. Set `DECODEBRAIN_DB_PATH` to use a different local database file. Schema migration 2 adds per-lesson playback position/revision and note revisions; it preserves existing lesson, note, completion and review data. Backup export is version 2 and restore also accepts version 1 backups.

## Existing learning rules

- First completion schedules review at +1, +7 and +30 calendar days.
- Forgot schedules +1 day; Difficult schedules +3 days from the actual review date.
- Local calendar arithmetic uses `YYYY-MM-DD` through `src/dates.ts`.
- Imports preserve learning data. Schema foreign-key restrictions prevent deleting lessons with history.

See [PROJECT_STATUS.md](PROJECT_STATUS.md) for verified implementation details and current status.
# decodebrain
