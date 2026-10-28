import type { Db } from "./db.ts";

export type VideoMetadata = { id: string; title: string; url: string; duration?: number | null };
export type ImportResult = { playlistId: number; added: number; updated: number; discovered: number; failed: number };

export function playlistIdFromUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.searchParams.get("list") || null;
  } catch { return null; }
}

/** Parse yt-dlp JSON without inventing names or links when extractor metadata is missing. */
export function parseYtDlpPlaylist(raw: string): { id: string; title: string; entries: VideoMetadata[]; failed: number } {
  const metadata = JSON.parse(raw) as { id?: unknown; title?: unknown; entries?: unknown[] };
  if (!Array.isArray(metadata.entries)) throw new Error("yt-dlp returned no playlist entries. Check the URL and playlist visibility.");
  const entries: VideoMetadata[] = [];
  let failed = 0;
  for (const item of metadata.entries) {
    if (!item || typeof item !== "object") { failed++; continue; }
    const v = item as Record<string, unknown>;
    const id = String(v.id || "").trim();
    const title = String(v.title || "").trim();
    if (!id || !title) { failed++; continue; }
    const url = String(v.webpage_url || v.original_url || v.url || `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`);
    const duration = v.duration === undefined || v.duration === null || v.duration === "" ? NaN : Number(v.duration);
    entries.push({ id, title, url, duration: Number.isFinite(duration) && duration >= 0 ? duration : null });
  }
  return { id: String(metadata.id || ""), title: String(metadata.title || "YouTube playlist"), entries, failed };
}

/** Reuse playlist records by YouTube ID, saved source URL ID, or matching title; preserve lesson history. */
export function importPlaylist(db: Db, input: { sectionId: number; playlistId?: string; sourceUrl: string; title: string; entries: VideoMetadata[]; failed?: number }): ImportResult {
  if (!db.prepare("SELECT id FROM sections WHERE id=?").get(input.sectionId)) throw new Error("Choose a valid curriculum section.");
  const youtubeId = input.playlistId || playlistIdFromUrl(input.sourceUrl);
  let existing = youtubeId ? db.prepare("SELECT id FROM playlists WHERE youtube_playlist_id=?").get(youtubeId) as { id: number } | undefined : undefined;
  if (!existing && youtubeId) {
    existing = db.prepare("SELECT id FROM playlists WHERE source_url LIKE ? ORDER BY id LIMIT 1").get(`%list=${youtubeId}%`) as { id: number } | undefined;
  }
  if (!existing) existing = db.prepare("SELECT id FROM playlists WHERE section_id=? AND title=? ORDER BY id LIMIT 1").get(input.sectionId, input.title) as { id: number } | undefined;
  let id: number;
  if (existing) {
    id = existing.id;
    db.prepare("UPDATE playlists SET section_id=?,title=?,youtube_playlist_id=COALESCE(?,youtube_playlist_id),source_url=? WHERE id=?").run(input.sectionId, input.title, youtubeId || null, input.sourceUrl, id);
  } else {
    const r = db.prepare("INSERT INTO playlists(section_id,position,title,youtube_playlist_id,source_url) VALUES(?,COALESCE((SELECT MAX(position)+1 FROM playlists WHERE section_id=?),0),?,?,?)").run(input.sectionId, input.sectionId, input.title, youtubeId || null, input.sourceUrl) as { lastInsertRowid: number | bigint };
    id = Number(r.lastInsertRowid);
  }
  const upsert = db.prepare(`INSERT INTO lessons(playlist_id,position,title,url,youtube_video_id,duration_seconds) VALUES(?,?,?,?,?,?)
    ON CONFLICT(playlist_id,youtube_video_id) WHERE youtube_video_id IS NOT NULL
    DO UPDATE SET title=excluded.title,url=excluded.url,position=excluded.position,duration_seconds=excluded.duration_seconds`);
  let added = 0, updated = 0;
  db.exec("BEGIN IMMEDIATE");
  try {
    input.entries.forEach((v, position) => {
      const before = db.prepare("SELECT id FROM lessons WHERE playlist_id=? AND youtube_video_id=?").get(id, v.id);
      upsert.run(id, position, v.title, v.url, v.id, v.duration ?? null);
      if (before) updated++; else added++;
    });
    db.exec("COMMIT");
  } catch (error) { db.exec("ROLLBACK"); throw error; }
  return { playlistId: id, added, updated, discovered: input.entries.length + (input.failed || 0), failed: input.failed || 0 };
}
