import { test } from "node:test";
import assert from "node:assert/strict";
import { PlaybackSaveQueue, StudyPlaybackController, type DraftStorage, type PlaybackRequest, type PlaybackResponse, type PlayerPort } from "../src/playback.ts";
import { getYouTubeVideoId, isYouTubeVideoId, youTubeEmbedErrorMessage } from "../src/youtube.ts";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "../src/schema.ts";
import { seedCourseSections } from "../src/seed.ts";
import type { Db } from "../src/db.ts";
import { savePlaybackProgress, saveStudyNote, StudyConflictError } from "../src/studyRepo.ts";

const VIDEO="abcdefghijk";
class MemoryStorage implements DraftStorage { values=new Map<string,string>();getItem(k:string){return this.values.get(k)||null;}setItem(k:string,v:string){this.values.set(k,v);}removeItem(k:string){this.values.delete(k);} }
class FakePlayer implements PlayerPort { time=0;duration=600;state=1;seeks:number[]=[];getCurrentTime(){return this.time;}getDuration(){return this.duration;}getPlayerState(){return this.state;}seekTo(s:number){this.seeks.push(s);this.time=s;} }
function setupDb(){const raw=new DatabaseSync(":memory:");const db=raw as unknown as Db;runMigrations(db);seedCourseSections(db);const section=db.prepare("SELECT id FROM sections WHERE code='01'").get() as {id:number};const playlistId=Number((db.prepare("INSERT INTO playlists(section_id,position,title) VALUES(?,0,'Python')").run(section.id) as {lastInsertRowid:number|bigint}).lastInsertRowid);const ids=[VIDEO,"zyxwvutsrqp"].map((id,i)=>Number((db.prepare("INSERT INTO lessons(playlist_id,position,title,url,youtube_video_id) VALUES(?,?,?, ?,?)").run(playlistId,i,`Video ${i}`,`https://www.youtube.com/watch?v=${id}`,id) as {lastInsertRowid:number|bigint}).lastInsertRowid));return {raw,db,ids};}

test("validates YouTube IDs and extracts only recognized YouTube URL formats",()=>{
  assert.equal(isYouTubeVideoId(VIDEO),true);assert.equal(isYouTubeVideoId("short"),false);
  assert.equal(getYouTubeVideoId("invalid","https://youtu.be/abcdefghijk?t=10"),VIDEO);
  assert.equal(getYouTubeVideoId(null,"https://www.youtube.com/shorts/abcdefghijk"),VIDEO);
  assert.equal(getYouTubeVideoId(null,"https://youtube.com.evil.example/watch?v=abcdefghijk"),null);
  assert.equal(getYouTubeVideoId(null,"https://example.com/watch?v=abcdefghijk"),null);
});

test("embed restrictions and unavailable videos get clear local fallback messages",()=>{
  assert.match(youTubeEmbedErrorMessage(101),/owner does not allow/);assert.match(youTubeEmbedErrorMessage(100),/unavailable, private or removed/);assert.match(youTubeEmbedErrorMessage(999),/notes remain available/);
});

test("player restoration seeks once after ready and playback position never implies completion",async()=>{
  const calls:number[]=[];const writer={save:async(s:number)=>{calls.push(s);},pageHide:()=>true};const controller=new StudyPlaybackController(writer,125);const player=new FakePlayer();
  assert.equal(controller.ready(player),true);assert.equal(controller.ready(player),false);assert.deepEqual(player.seeks,[125]);
  player.state=1;player.time=180;controller.tick();await Promise.resolve();assert.equal(controller.percent,30);assert.equal(controller.didEnd,false);
});

test("pause, ended, periodic ticks and page hide persist positions through the writer",async()=>{
  const saves:Array<[number,boolean]> = [],beacons:PlaybackRequest[]=[];const writer={save:async(s:number,force=false)=>{saves.push([s,force]);},pageHide:(s:number,send:(r:PlaybackRequest)=>boolean)=>send({lessonId:1,positionSeconds:s,expectedRevision:0})};
  const controller=new StudyPlaybackController(writer,0),player=new FakePlayer();controller.ready(player);player.time=20;player.state=1;controller.tick();controller.pause();player.time=30;controller.ended();assert.equal(controller.didEnd,true);assert.equal(controller.pageHide(r=>{beacons.push(r);return true;}),true);await Promise.resolve();
  assert.deepEqual(saves,[[20,false],[20,true],[30,true]]);assert.deepEqual(beacons,[{lessonId:1,positionSeconds:30,expectedRevision:0}]);
});

test("progress queues serialize writes, coalesce delayed updates and isolate lesson IDs",async()=>{
  const calls:PlaybackRequest[]=[];let resolveFirst!:(r:PlaybackResponse)=>void;
  const transport=(request:PlaybackRequest)=>{calls.push(request);if(calls.length===1)return new Promise<PlaybackResponse>(resolve=>{resolveFirst=resolve;});return Promise.resolve({positionSeconds:request.positionSeconds,revision:request.expectedRevision+1});};
  const queue=new PlaybackSaveQueue(8,0,0,transport);const first=queue.save(30);void queue.save(48);resolveFirst({positionSeconds:30,revision:1});await first;
  assert.deepEqual(calls,[{lessonId:8,positionSeconds:30,expectedRevision:0},{lessonId:8,positionSeconds:48,expectedRevision:1}]);assert.equal(queue.savedPosition,48);
  const other:PlaybackRequest[]=[];const q2=new PlaybackSaveQueue(9,0,0,async request=>{other.push(request);return {positionSeconds:request.positionSeconds,revision:1};});await q2.save(9);
  assert.deepEqual(other,[{lessonId:9,positionSeconds:9,expectedRevision:0}]);
});

test("failed progress stays in local retry storage until the server acknowledges it",async()=>{
  const storage=new MemoryStorage(),states:string[]=[];let attempts=0;
  const queue=new PlaybackSaveQueue(4,0,0,async request=>{attempts++;if(attempts===1)throw new Error("offline");return {positionSeconds:request.positionSeconds,revision:1};},storage,(status)=>states.push(status));
  await queue.save(75);assert.equal(queue.hasUnsavedProgress,true);assert.equal(PlaybackSaveQueue.readDraft(storage,4,0)?.positionSeconds,75);assert.ok(states.includes("unsaved"));
  await queue.retry();assert.equal(queue.hasUnsavedProgress,false);assert.equal(storage.getItem("decodebrain:playback:4"),null);assert.equal(queue.savedPosition,75);
});

test("server progress is per lesson, revision guarded, and does not complete from seeking",()=>{
  const {raw,db,ids}=setupDb();try{
    const first=savePlaybackProgress(db,ids[0]!,599,0);assert.deepEqual(first,{lessonId:ids[0],positionSeconds:599,revision:1});
    assert.throws(()=>savePlaybackProgress(db,ids[0]!,10,0),StudyConflictError);
    const second=savePlaybackProgress(db,ids[1]!,77,0);assert.equal(second.positionSeconds,77);
    const row={...(db.prepare("SELECT playback_position_seconds,status FROM lessons WHERE id=?").get(ids[0]) as {playback_position_seconds:number;status:string})};
    assert.deepEqual(row,{playback_position_seconds:599,status:"in_progress"});
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM reviews").get() as {n:number}).n,0);
  }finally{raw.close();}
});

test("notes are keyed to a lesson and field, revision checked and restored from SQLite",()=>{
  const {raw,db,ids}=setupDb();try{
    const note=saveStudyNote(db,{lessonId:ids[0]!,field:"notes",body:"05:32 — default arguments",expectedRevision:-1});assert.ok(note);assert.equal(note.body,"05:32 — default arguments");
    const updated=saveStudyNote(db,{lessonId:ids[0]!,field:"notes",body:"Newer draft",noteId:note.id,expectedRevision:0});assert.equal(updated?.revision,1);
    assert.throws(()=>saveStudyNote(db,{lessonId:ids[0]!,field:"notes",body:"Old delayed draft",noteId:note.id,expectedRevision:0}),StudyConflictError);
    saveStudyNote(db,{lessonId:ids[1]!,field:"code",body:"print('separate')",expectedRevision:-1});
    const rows=db.prepare("SELECT lesson_id,title,body FROM notes ORDER BY id").all().map(row=>({...row as Record<string,unknown>})) as Array<{lesson_id:number;title:string;body:string}>;
    assert.deepEqual(rows,[{lesson_id:ids[0],title:"Study Mode: notes",body:"Newer draft"},{lesson_id:ids[1],title:"Study Mode: code",body:"print('separate')"}]);
  }finally{raw.close();}
});
