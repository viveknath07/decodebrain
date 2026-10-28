import { NextRequest, NextResponse } from "next/server";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { appDb, replaceAppDb } from "@/src/appDb";
import { toLocalDate } from "@/src/dates";
import { getWeeklySummary } from "@/src/weekly";
import { savePlaybackProgress, saveStudyNote, type StudyNoteField } from "@/src/studyRepo";
import { markLessonCompleted, completeReviewInDb, getReviewBuckets } from "@/src/reviewRepo";
import { importPlaylist, parseYtDlpPlaylist, playlistIdFromUrl } from "@/src/playlistImport";

export const runtime = "nodejs";

const db = () => appDb();
const execFileAsync = promisify(execFile);
const json = (data: unknown, status = 200) => NextResponse.json(data, { status });

export async function GET(request: NextRequest) {
  try {
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/api\/?/, "");
    const d = db();
    if (path === "backup") {
      const tables = ["sections", "playlists", "lessons", "study_sessions", "reviews", "daily_logs", "daily_log_lessons", "notes", "tags", "note_tags", "note_links", "app_state"];
      const data = Object.fromEntries(tables.map((table) => [table, d.prepare(`SELECT * FROM ${table}`).all()]));
      return json({ format: "decodebrain-backup", schemaVersion: 2, exportedAt: new Date().toISOString(), data });
    }
    if (path === "data") {
      const sections = d.prepare(`SELECT s.*, COUNT(DISTINCT p.id) playlists, COUNT(l.id) lessons,
        SUM(CASE WHEN l.status='completed' THEN 1 ELSE 0 END) completed
        FROM sections s LEFT JOIN playlists p ON p.section_id=s.id LEFT JOIN lessons l ON l.playlist_id=p.id
        GROUP BY s.id ORDER BY s.position`).all();
      const playlists = d.prepare(`SELECT p.*,s.title section_title,s.code section_code,COUNT(l.id) lesson_count,
        SUM(CASE WHEN l.status='completed' THEN 1 ELSE 0 END) completed
        FROM playlists p JOIN sections s ON s.id=p.section_id LEFT JOIN lessons l ON l.playlist_id=p.id
        GROUP BY p.id ORDER BY s.position,p.position`).all();
      const lessons = d.prepare(`SELECT l.*,p.title playlist_title,s.title section_title FROM lessons l JOIN playlists p ON p.id=l.playlist_id JOIN sections s ON s.id=p.section_id ORDER BY s.position,p.position,l.position`).all();
      const today = toLocalDate();
      const buckets = getReviewBuckets(d, today);
      const totals = d.prepare(`SELECT COUNT(*) total,SUM(status='completed') completed,SUM(status='in_progress') in_progress,SUM(status='completed' AND completed_on=?) completed_today FROM lessons`).get(today);
      const sessions = d.prepare(`SELECT COUNT(*) count,COALESCE(SUM(duration_minutes),0) minutes FROM study_sessions WHERE study_date=?`).get(today);
      const notes = d.prepare(`SELECT n.*,l.title lesson_title FROM notes n LEFT JOIN lessons l ON l.id=n.lesson_id ORDER BY n.updated_at DESC`).all();
      const journal = d.prepare(`SELECT * FROM daily_logs ORDER BY log_date DESC,session_number DESC LIMIT 50`).all();
      const state = d.prepare("SELECT key,value FROM app_state").all() as Array<{key:string,value:string}>;
      const weekly = getWeeklySummary(d, today);
      return json({ sections, playlists, lessons, buckets, totals, sessions, notes, journal, weekly, state: Object.fromEntries(state.map((r) => [r.key, r.value])), today });
    }
    return json({ error: "Unknown endpoint" }, 404);
  } catch (error) { return json({ error: (error as Error).message }, 500); }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const d = db();
    switch (body.action) {
      case "addPlaylist": {
        const sectionId = Number(body.sectionId), title = String(body.title ?? "").trim();
        if (!title || !d.prepare("SELECT id FROM sections WHERE id=?").get(sectionId)) throw new Error("Choose a curriculum section and enter a playlist title.");
        const r = d.prepare("INSERT INTO playlists(section_id,position,title,youtube_playlist_id,source_url) VALUES(?,COALESCE((SELECT MAX(position)+1 FROM playlists WHERE section_id=?),0),?,?,?)").run(sectionId,sectionId,title,body.youtubePlaylistId||null,body.url||null) as {lastInsertRowid:number|bigint};
        return json({ id:Number(r.lastInsertRowid) });
      }
      case "addLesson": {
        const playlistId=Number(body.playlistId), title=String(body.title??"").trim(); if(!title) throw new Error("A lesson title is required.");
        const r=d.prepare("INSERT INTO lessons(playlist_id,position,title,url,youtube_video_id) VALUES(?,COALESCE((SELECT MAX(position)+1 FROM lessons WHERE playlist_id=?),0),?,?,?)").run(playlistId,playlistId,title,body.url||null,body.videoId||null) as {lastInsertRowid:number|bigint}; return json({id:Number(r.lastInsertRowid)});
      }
      case "status": {
        const lessonId=Number(body.lessonId), status=String(body.status);
        if(status==="completed") markLessonCompleted(d,lessonId,String(body.date||toLocalDate()));
        else if(status==="in_progress"||status==="not_started") d.prepare("UPDATE lessons SET status=?,completed_on=NULL,last_active_at=datetime('now') WHERE id=?").run(status,lessonId);
        else throw new Error("Invalid lesson status.");
        d.prepare("INSERT INTO app_state(key,value) VALUES('last_lesson_id',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(lessonId)); return json({ok:true});
      }
      case "playback": {
        const result=savePlaybackProgress(d,Number(body.lessonId),Number(body.positionSeconds),Number(body.expectedRevision));
        return json(result);
      }
      case "studyNote": {
        const fields=["notes","concepts","code","questions"];
        if(!fields.includes(String(body.field))) throw new Error("Invalid lesson note.");
        const result=saveStudyNote(d,{lessonId:Number(body.lessonId),field:String(body.field) as StudyNoteField,body:String(body.body??""),noteId:body.noteId?Number(body.noteId):null,expectedRevision:Number(body.expectedRevision)});
        return json({note:result});
      }
      case "note": {
        const bodyText=String(body.body??"").trim(); if(!bodyText) throw new Error("Note content cannot be empty.");
        const kind=["note","takeaway","snippet","mistake","question"].includes(body.kind)?body.kind:"note";
        d.prepare("INSERT INTO notes(lesson_id,kind,title,body) VALUES(?,?,?,?)").run(body.lessonId?Number(body.lessonId):null,kind,String(body.title??"").trim()||null,bodyText); return json({ok:true});
      }
      case "journal": {
        const date=String(body.date||toLocalDate());
        const r=d.prepare(`INSERT INTO daily_logs(log_date,session_number,studied,concepts_learned,understood_well,confused_about,coding_attempted,mistakes,to_revise,next_action)
          VALUES(?,COALESCE((SELECT MAX(session_number)+1 FROM daily_logs WHERE log_date=?),1),?,?,?,?,?,?,?,?)`).run(date,date,...["studied","conceptsLearned","understoodWell","confusedAbout","codingAttempted","mistakes","toRevise","nextAction"].map((k)=>String(body[k]??"").trim()||null));
        const logId=Number((r as {lastInsertRowid:number|bigint}).lastInsertRowid); if(body.lessonId) d.prepare("INSERT OR IGNORE INTO daily_log_lessons(log_id,lesson_id) VALUES(?,?)").run(logId,Number(body.lessonId));
        if(body.lessonId) d.prepare("INSERT INTO study_sessions(lesson_id,study_date,duration_minutes,notes) VALUES(?,?,?,?)").run(Number(body.lessonId),date,body.durationMinutes!==null&&body.durationMinutes!==undefined&&body.durationMinutes!==""&&Number.isFinite(Number(body.durationMinutes))?Number(body.durationMinutes):null,String(body.studied??"").trim()||null);
        if(body.nextAction) d.prepare("INSERT INTO app_state(key,value) VALUES('next_session',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(body.nextAction)); if(body.lessonId) d.prepare("INSERT INTO app_state(key,value) VALUES('last_lesson_id',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(body.lessonId));
        if(body.nextAction && body.lessonId) d.prepare("UPDATE lessons SET next_action=? WHERE id=?").run(String(body.nextAction),Number(body.lessonId));
        return json({ok:true});
      }
      case "confidence": {
        const confidence=body.confidence===""||body.confidence===null||body.confidence===undefined?null:Number(body.confidence), lessonId=Number(body.lessonId);
        if(confidence!==null&&(!Number.isInteger(confidence)||confidence<1||confidence>5)) throw new Error("Confidence must be between 1 and 5.");
        const result=d.prepare("UPDATE lessons SET confidence=?,last_active_at=datetime('now') WHERE id=?").run(confidence,lessonId) as {changes:number|bigint};
        if(!Number(result.changes)) throw new Error("Lesson does not exist.");
        return json({ok:true});
      }
      case "review": {
        completeReviewInDb(d,Number(body.reviewId),{rating:body.rating,completedOn:String(body.date||toLocalDate()),notes:body.notes}); return json({ok:true});
      }
      case "import": {
        const rows=body.rows; if(!Array.isArray(rows)||rows.length>5000) throw new Error("Provide a CSV with at most 5,000 rows.");
        const sectionId=Number(body.sectionId); if(!d.prepare("SELECT id FROM sections WHERE id=?").get(sectionId)) throw new Error("Choose a valid section first.");
        const title=String(body.playlistTitle||"Imported playlist").trim(); let playlist=(body.youtubePlaylistId?d.prepare("SELECT id FROM playlists WHERE youtube_playlist_id=?").get(body.youtubePlaylistId):d.prepare("SELECT id FROM playlists WHERE section_id=? AND title=? ORDER BY id LIMIT 1").get(sectionId,title)) as {id:number}|undefined;
        let playlistId:number; if(playlist) playlistId=playlist.id; else {const result=d.prepare("INSERT INTO playlists(section_id,position,title,youtube_playlist_id,source_url) VALUES(?,COALESCE((SELECT MAX(position)+1 FROM playlists WHERE section_id=?),0),?,?,?)").run(sectionId,sectionId,title,body.youtubePlaylistId||null,body.playlistUrl||null) as {lastInsertRowid:number|bigint}; playlistId=Number(result.lastInsertRowid);}
        const upsert=d.prepare(`INSERT INTO lessons(playlist_id,position,title,url,youtube_video_id,duration_seconds) VALUES(?,?,?,?,?,?)
          ON CONFLICT(playlist_id,youtube_video_id) WHERE youtube_video_id IS NOT NULL DO UPDATE SET title=excluded.title,url=excluded.url,position=excluded.position,duration_seconds=excluded.duration_seconds`);
        let added=0,updated=0;
        d.exec("BEGIN IMMEDIATE"); try { for(let i=0;i<rows.length;i++){const row=rows[i] as Record<string,unknown>; const lessonTitle=String(row.title??row.name??"").trim();if(!lessonTitle)continue;const videoId=String(row.videoId??row.youtube_video_id??"").trim()||null;const before=videoId?d.prepare("SELECT id FROM lessons WHERE playlist_id=? AND youtube_video_id=?").get(playlistId,videoId):null;upsert.run(playlistId,i,lessonTitle,String(row.url??row.link??"")||null,videoId,Number.isFinite(Number(row.duration))&&row.duration!==""?Number(row.duration):null);if(before)updated++;else added++;}d.exec("COMMIT"); } catch(e){d.exec("ROLLBACK");throw e;}
        return json({added,updated,playlistId});
      }
      case "youtube": {
        const sourceUrl=String(body.url??"").trim(), sectionId=Number(body.sectionId);
        if(!/^https?:\/\/(www\.)?(youtube\.com|youtu\.be)\//i.test(sourceUrl))throw new Error("Enter a YouTube playlist URL.");
        if(!d.prepare("SELECT id FROM sections WHERE id=?").get(sectionId))throw new Error("Choose a valid curriculum section.");
        let metadata:ReturnType<typeof parseYtDlpPlaylist>;
        try { const {stdout}=await execFileAsync("yt-dlp",["--dump-single-json","--no-warnings","--ignore-errors",sourceUrl],{timeout:300000,maxBuffer:100*1024*1024});metadata=parseYtDlpPlaylist(stdout); }
        catch(e){const err=e as NodeJS.ErrnoException&{stderr?:string;stdout?:string};if(err.code==="ENOENT")throw new Error("yt-dlp is not installed. Install it with: brew install yt-dlp");if(err.stdout){try{metadata=parseYtDlpPlaylist(err.stdout);metadata.failed+=1;}catch{throw new Error(`YouTube import failed: ${(err.stderr||err.message||"yt-dlp could not read this playlist.").slice(0,500)}`)}}else throw new Error(`YouTube import failed: ${(err.stderr||err.message||"yt-dlp could not read this playlist.").slice(0,500)}`);}
        if(metadata.entries.length>5000)throw new Error("This playlist has more than 5,000 items and cannot be imported in one pass.");
        return json(importPlaylist(d,{sectionId,playlistId:metadata.id||playlistIdFromUrl(sourceUrl)||undefined,sourceUrl,title:metadata.title,entries:metadata.entries,failed:metadata.failed}));
      }
      case "discoverPlaylists": {
        const sourceUrl=String(body.url??"").trim();
        if(!/^https?:\/\/(www\.)?(youtube\.com|youtu\.be)\//i.test(sourceUrl))throw new Error("Enter a YouTube channel or playlist URL.");
        if(playlistIdFromUrl(sourceUrl))throw new Error("This is already a playlist URL. Choose Import playlist; discovery is for channel URLs.");
        try {
          const {stdout}=await execFileAsync("yt-dlp",["--flat-playlist","--dump-single-json","--no-warnings",sourceUrl],{timeout:120000,maxBuffer:30*1024*1024});
          const result=JSON.parse(stdout) as {entries?:Array<Record<string,unknown>>};
          if(!Array.isArray(result.entries))throw new Error("No playlists were found. Enter a channel URL with /playlists or a playlist URL.");
          const playlists=result.entries.map((p)=>({id:String(p.id||""),title:String(p.title||""),url:String(p.url||p.webpage_url||"")})).filter((p)=>p.id&&p.title).map((p)=>({...p,url:p.url.startsWith("http")?p.url:`https://www.youtube.com/playlist?list=${encodeURIComponent(p.id)}`}));
          if(!playlists.length)throw new Error("No playlists were found for this channel.");
          return json({playlists});
        } catch(e) { const err=e as NodeJS.ErrnoException&{stderr?:string};if(err.code==="ENOENT")throw new Error("yt-dlp is not installed. Install it with: brew install yt-dlp");throw new Error(`Playlist discovery failed: ${(err.stderr||err.message||"yt-dlp could not read this channel.").slice(0,500)}`); }
      }
      case "restore": {
        const pack=body.backup; const names=["sections","playlists","lessons","study_sessions","reviews","daily_logs","daily_log_lessons","notes","tags","note_tags","note_links","app_state"];
        if(pack?.format!=="decodebrain-backup"||![1,2].includes(pack?.schemaVersion)||!pack.data||names.some(n=>!Array.isArray(pack.data[n])))throw new Error("That file is not a valid DecodeBrain backup.");
        for(const name of names) for(const row of pack.data[name]) { if(!row||typeof row!=="object") throw new Error("Backup contains an invalid row."); }
        const currentSections=d.prepare("SELECT id,code,title FROM sections ORDER BY id").all() as Array<{id:number;code:string;title:string}>;
        const backupSections=pack.data.sections as Array<{id:number;code:string;title:string}>;
        if(currentSections.length!==backupSections.length||currentSections.some((s,i)=>s.id!==backupSections[i]?.id||s.code!==backupSections[i]?.code||s.title!==backupSections[i]?.title))throw new Error("This backup uses a different curriculum section list and cannot be restored safely.");
        const cleanData=JSON.parse(JSON.stringify(pack.data)) as Record<string,Record<string,unknown>[]>;
        replaceAppDb((replacement)=>{replacement.exec("BEGIN IMMEDIATE");try{for(const name of names.filter(n=>n!=="sections")){const rows=cleanData[name];for(const row of rows){const cols=Object.keys(row);if(!cols.length||cols.some(c=>!/^[a-z_]+$/.test(c)))throw new Error("Backup contains an invalid column.");try{replacement.prepare(`INSERT INTO ${name}(${cols.join(",")}) VALUES(${cols.map(()=>"?").join(",")})`).run(...cols.map(c=>row[c] as string|number|bigint|null|Uint8Array));}catch(e){throw new Error(`Could not restore ${name} row ${JSON.stringify(row)}: ${(e as Error).message}`);}}}replacement.exec("COMMIT");}catch(e){replacement.exec("ROLLBACK");throw e;}});
        return json({ok:true});
      }
      default: return json({error:"Unknown action"},400);
    }
  } catch(error) { const err=error as Error&{status?:number;details?:Record<string,unknown>}; return json({error:err.message,...err.details},err.status||400); }
}
