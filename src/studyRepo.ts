import type { Db } from "./db.ts";
import { withTransaction } from "./db.ts";
import { getYouTubeVideoId } from "./youtube.ts";

const NOTE_FIELDS = { notes:"note", concepts:"takeaway", code:"snippet", questions:"question" } as const;
export type StudyNoteField = keyof typeof NOTE_FIELDS;

export class StudyConflictError extends Error {
  status = 409;
  details: Record<string, unknown>;
  constructor(message: string, details: Record<string, unknown> = {}) { super(message); this.name="StudyConflictError"; this.details=details; }
}

export function savePlaybackProgress(db: Db, lessonId: number, positionSeconds: number, expectedRevision: number): { lessonId:number; positionSeconds:number; revision:number } {
  if(!Number.isSafeInteger(lessonId)||lessonId<1||!Number.isFinite(positionSeconds)||positionSeconds<0||positionSeconds>86400||!Number.isSafeInteger(expectedRevision)||expectedRevision<0) throw new Error("Invalid playback progress.");
  return withTransaction(db,()=>{
    const lesson=db.prepare("SELECT youtube_video_id,url,playback_position_seconds,playback_revision FROM lessons WHERE id=?").get(lessonId) as {youtube_video_id:string|null;url:string|null;playback_position_seconds:number;playback_revision:number}|undefined;
    if(!lesson) throw new Error("Lesson does not exist.");
    if(!getYouTubeVideoId(lesson.youtube_video_id,lesson.url)) throw new Error("This lesson does not have a valid YouTube video ID.");
    if(lesson.playback_revision!==expectedRevision) throw new StudyConflictError("Playback progress changed in another session.",{lessonId,positionSeconds:lesson.playback_position_seconds,revision:lesson.playback_revision});
    const saved=Math.round(positionSeconds);
    const result=db.prepare(`UPDATE lessons SET playback_position_seconds=?,playback_revision=playback_revision+1,last_active_at=datetime('now'),status=CASE WHEN status='not_started' THEN 'in_progress' ELSE status END WHERE id=? AND playback_revision=?`).run(saved,lessonId,expectedRevision) as {changes:number|bigint};
    if(!Number(result.changes)) throw new StudyConflictError("Playback progress changed in another session.",{lessonId});
    db.prepare("INSERT INTO app_state(key,value) VALUES('last_lesson_id',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(lessonId));
    return {lessonId,positionSeconds:saved,revision:expectedRevision+1};
  });
}

export interface SaveStudyNoteInput { lessonId:number; field:StudyNoteField; body:string; noteId?:number|null; expectedRevision:number }
export interface SavedStudyNote { id:number; lesson_id:number; kind:string; title:string; body:string; revision:number; updated_at:string }

export function saveStudyNote(db: Db, input: SaveStudyNoteInput): SavedStudyNote | null {
  if(!Number.isSafeInteger(input.lessonId)||input.lessonId<1||!(input.field in NOTE_FIELDS)||typeof input.body!=="string"||!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision < -1) throw new Error("Invalid lesson note.");
  const title=`Study Mode: ${input.field}`;
  return withTransaction(db,()=>{
    if(!db.prepare("SELECT id FROM lessons WHERE id=?").get(input.lessonId)) throw new Error("Lesson does not exist.");
    const existing=input.noteId?db.prepare("SELECT id,revision FROM notes WHERE id=? AND lesson_id=? AND title=?").get(input.noteId,input.lessonId,title) as {id:number;revision:number}|undefined:db.prepare("SELECT id,revision FROM notes WHERE lesson_id=? AND title=? ORDER BY id LIMIT 1").get(input.lessonId,title) as {id:number;revision:number}|undefined;
    if(input.noteId&&!existing) throw new Error("This study note no longer exists for the selected lesson.");
    if(existing){
      if(existing.revision!==input.expectedRevision) throw new StudyConflictError("This note changed in another session. Reload to get the latest version.",{revision:existing.revision});
      const changed=db.prepare("UPDATE notes SET body=?,revision=revision+1,updated_at=datetime('now') WHERE id=? AND lesson_id=? AND revision=?").run(input.body,existing.id,input.lessonId,input.expectedRevision) as {changes:number|bigint};
      if(!Number(changed.changes)) throw new StudyConflictError("This note changed in another session.");
      return db.prepare("SELECT * FROM notes WHERE id=?").get(existing.id) as SavedStudyNote;
    }
    if(input.expectedRevision!==-1) throw new StudyConflictError("A new version of this note was saved elsewhere.",{revision:0});
    if(!input.body.trim()) return null;
    const inserted=db.prepare("INSERT INTO notes(lesson_id,kind,title,body) VALUES(?,?,?,?)").run(input.lessonId,NOTE_FIELDS[input.field],title,input.body) as {lastInsertRowid:number|bigint};
    return db.prepare("SELECT * FROM notes WHERE id=?").get(Number(inserted.lastInsertRowid)) as SavedStudyNote;
  });
}
