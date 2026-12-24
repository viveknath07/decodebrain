# DecodeBrain development instructions

- Preserve the existing tested core under `src/` and tests under `tests/`. Add app integration around it; modify the core only for necessary, reviewable enhancements.
- Keep all SQLite access on the Node.js server. The app uses Node's built-in `node:sqlite` and needs Node >=22.18.
- Database file defaults to `data/decodebrain.sqlite`; `DECODEBRAIN_DB_PATH` can select another local file (useful for isolated smoke checks).
- Use `runMigrations` and `seedCourseSections` on DB initialization. Use `toLocalDate()` for calendar operations.
- Imports must update lesson metadata only on `(playlist_id, youtube_video_id)` conflict. Never erase progress, notes, sessions, or reviews during import.
- Ask for a clear user confirmation before a restore because it replaces all current database contents. Keep a transaction and roll back failed restores.
- Before handing off, run `npm test`, `npm run typecheck`, and `npm run build` when the environment supports them. Do not add fake course content to the user's database.
- Postman CLI is installed at `/Users/pallativiveknath/.local/bin/postman` (not on PATH) for API engineering work.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
