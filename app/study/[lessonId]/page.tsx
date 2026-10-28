"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PlaybackSaveQueue, StudyPlaybackController, type PlaybackRequest, type PlaybackStatus, type PlayerPort } from "@/src/playback";
import { getYouTubeVideoId, youTubeEmbedErrorMessage } from "@/src/youtube";

type Row = Record<string, any>;
type StudyData = { lessons: Row[]; notes: Row[]; state: Record<string,string> };
type YTPlayer = PlayerPort & { destroy(): void; playVideo(): void; pauseVideo(): void };
type YTApi = { Player: new (element: HTMLElement, options: Row) => YTPlayer; PlayerState: { ENDED:number; PLAYING:number; PAUSED:number; BUFFERING:number; CUED:number } };
type BrowserWindow = Window & { YT?: YTApi; onYouTubeIframeAPIReady?: () => void };
type PlayerEvent = { target: YTPlayer; data: number };

let youtubeApiPromise: Promise<YTApi> | null = null;
function loadYouTubeApi(): Promise<YTApi> {
  const win=window as BrowserWindow;
  if(win.YT?.Player) return Promise.resolve(win.YT);
  if(youtubeApiPromise) return youtubeApiPromise!;
  youtubeApiPromise=new Promise<YTApi>((resolve,reject)=>{
    const timeout=window.setTimeout(()=>reject(new Error("YouTube player took too long to load.")),15000);
    const previous=win.onYouTubeIframeAPIReady;
    win.onYouTubeIframeAPIReady=()=>{previous?.();window.clearTimeout(timeout);if(win.YT?.Player)resolve(win.YT);else reject(new Error("YouTube player did not initialize."));};
    let script=document.querySelector<HTMLScriptElement>('script[src="https://www.youtube.com/iframe_api"]');
    if(!script){script=document.createElement("script");script.src="https://www.youtube.com/iframe_api";script.async=true;script.onerror=()=>{window.clearTimeout(timeout);reject(new Error("Could not load the YouTube player. Your notes are still available."));};document.head.appendChild(script);}
  }).catch(error=>{youtubeApiPromise=null;throw error;});
  return youtubeApiPromise!;
}

const timeLabel=(value:number)=>{const seconds=Math.max(0,Math.floor(value||0));return `${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,"0")}`;};
const NOTE_FIELDS=[
  {key:"notes",label:"Lesson notes",kind:"note",placeholder:"Write your notes here. Add timestamps such as 05:32 — default arguments."},
  {key:"concepts",label:"Key concepts",kind:"takeaway",placeholder:"Concepts you want to remember…"},
  {key:"code",label:"Code snippets",kind:"snippet",placeholder:"Paste or type code…"},
  {key:"questions",label:"Questions and doubts",kind:"question",placeholder:"What should you clarify?"},
] as const;

type StudyNote = { id:number; lesson_id:number; kind:string; title:string; body:string; revision:number };

export default function StudyModePage(){
  const params=useParams<{lessonId:string}>();
  const lessonId=Number(params.lessonId);
  const [data,setData]=useState<StudyData|null>(null),[loadError,setLoadError]=useState(""),[apiError,setApiError]=useState("");
  const [resumeAt,setResumeAt]=useState(0),[currentTime,setCurrentTime]=useState(0),[duration,setDuration]=useState(0),[progressStatus,setProgressStatus]=useState<PlaybackStatus>("saved");
  const [resumeNotice,setResumeNotice]=useState(""),[playerError,setPlayerError]=useState(""),[playerState,setPlayerState]=useState("Loading player…"),[ended,setEnded]=useState(false),[completeSaved,setCompleteSaved]=useState(false),[savingComplete,setSavingComplete]=useState(false);
  const mountRef=useRef<HTMLDivElement>(null),playerRef=useRef<YTPlayer|null>(null),controllerRef=useRef<StudyPlaybackController|null>(null),queueRef=useRef<PlaybackSaveQueue|null>(null),startedRef=useRef(false);
  const refresh=useCallback(async()=>{try{const response=await fetch("/api/data",{cache:"no-store"});const value=await response.json();if(!response.ok)throw new Error(value.error||"Could not load lesson.");setData(value);}catch(error){setLoadError((error as Error).message);}},[]);
  useEffect(()=>{if(!Number.isSafeInteger(lessonId)||lessonId<1){setLoadError("That lesson address is not valid.");return;}void refresh();},[lessonId,refresh]);
  const lessons=data?.lessons||[];const lesson=lessons.find(item=>item.id===lessonId);
  const videoId=lesson?getYouTubeVideoId(lesson.youtube_video_id,lesson.url):null;
  const index=lessons.findIndex(item=>item.id===lessonId),previous=index>0?lessons[index-1]:null,next=index>=0?lessons[index+1]:null;
  const otherNotes=useMemo(()=>data?.notes.filter(note=>note.lesson_id===lessonId&&!String(note.title||"").startsWith("Study Mode: "))||[],[data?.notes,lessonId]);

  useEffect(()=>{
    if(!lesson||!videoId||!mountRef.current)return;
    let disposed=false,finalAttempted=false,uiTimer=0,saveTimer=0;startedRef.current=false;
    const revision=Number(lesson.playback_revision||0),savedPosition=Number(lesson.playback_position_seconds||0);
    let localDraft:ReturnType<typeof PlaybackSaveQueue.readDraft>=null;
    try{localDraft=PlaybackSaveQueue.readDraft(window.localStorage,lessonId,revision);if(!localDraft){const raw=window.localStorage.getItem(`decodebrain:playback:${lessonId}`);if(raw)window.localStorage.removeItem(`decodebrain:playback:${lessonId}`);}}catch{/* local storage is optional retry protection */}
    const startPosition=localDraft?.positionSeconds??savedPosition;
    setResumeAt(startPosition);setCurrentTime(startPosition);setDuration(0);setEnded(false);setPlayerError("");setProgressStatus("saved");setPlayerState("Loading player…");
    const transport=async(request:PlaybackRequest)=>{
      const response=await fetch("/api",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"playback",...request})});
      const value=await response.json();
      if(!response.ok){const error=new Error(value.error||"Could not save playback progress.") as Error&{status:number};error.status=response.status;throw error;}
      return {positionSeconds:Number(value.positionSeconds),revision:Number(value.revision)};
    };
    const storage={getItem:(key:string)=>window.localStorage.getItem(key),setItem:(key:string,value:string)=>window.localStorage.setItem(key,value),removeItem:(key:string)=>window.localStorage.removeItem(key)};
    const queue=new PlaybackSaveQueue(lessonId,savedPosition,revision,transport,storage,(status,message)=>{if(!disposed){setProgressStatus(status);if(status==="unsaved")setApiError(message||"Progress is saved locally and will retry.");else if(status==="saved")setApiError("");else if(status==="conflict")setApiError(message||"Progress changed in another session. Reload to get the latest saved position.");}});
    queueRef.current=queue;
    if(localDraft)void queue.save(localDraft.positionSeconds,true);
    let controller:StudyPlaybackController|null=null;
    const unloadSend=(request:PlaybackRequest)=>navigator.sendBeacon("/api",new Blob([JSON.stringify({action:"playback",...request})],{type:"application/json"}));
    const finalize=()=>{if(finalAttempted)return;finalAttempted=true;controller?.pageHide(unloadSend);};
    const onPageHide=()=>finalize();
    window.addEventListener("pagehide",onPageHide);
    loadYouTubeApi().then(YT=>{
      if(disposed||!mountRef.current)return;
      const player=new YT.Player(mountRef.current,{width:"100%",height:"100%",videoId,playerVars:{autoplay:0,controls:1,rel:0,playsinline:1,enablejsapi:1,origin:window.location.origin},events:{
        onReady:(event:PlayerEvent)=>{if(disposed)return;playerRef.current=event.target;controller=new StudyPlaybackController(queue,startPosition);controllerRef.current=controller;const restored=controller.ready(event.target);if(restored)setResumeNotice(`Resumed at ${timeLabel(startPosition)}.`);else setResumeNotice("");setPlayerState("Ready");setDuration(event.target.getDuration()||0);setCurrentTime(event.target.getCurrentTime()||startPosition);uiTimer=window.setInterval(()=>{if(disposed||!controller)return;setCurrentTime(controller.currentTime);setDuration(controller.duration||0);},1000);saveTimer=window.setInterval(()=>controller?.tick(),8000);},
        onStateChange:(event:PlayerEvent)=>{if(disposed)return;const state=event.data;controller?.stateChanged(state);const states=YT.PlayerState;if(state===states.PLAYING){setPlayerState("Playing");setEnded(false);if(!startedRef.current){startedRef.current=true;if(lesson.status!=="completed")void fetch("/api",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"status",lessonId,status:"in_progress"})}).then(()=>refresh()).catch(()=>{});}}else if(state===states.PAUSED)setPlayerState("Paused");else if(state===states.ENDED){setPlayerState("Video ended");setEnded(true);}else if(state===states.BUFFERING)setPlayerState("Buffering…");else if(state===states.CUED)setPlayerState("Ready");},
        onError:(event:{data:number})=>{if(disposed)return;setPlayerError(youTubeEmbedErrorMessage(event.data));setPlayerState("Playback unavailable");},
      }});
      playerRef.current=player;
    }).catch(error=>{if(!disposed){setPlayerError((error as Error).message);setPlayerState("Playback unavailable");}});
    return()=>{finalize();disposed=true;window.removeEventListener("pagehide",onPageHide);window.clearInterval(uiTimer);window.clearInterval(saveTimer);try{playerRef.current?.destroy();}catch{/* player may not have finished loading */}playerRef.current=null;controllerRef.current=null;queueRef.current=null;};
  },[lesson?.id,videoId]);

  const markComplete=async()=>{setSavingComplete(true);setApiError("");try{const response=await fetch("/api",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"status",lessonId,status:"completed"})});const value=await response.json();if(!response.ok)throw new Error(value.error||"Could not mark the lesson complete.");setCompleteSaved(true);await refresh();}catch(error){setApiError((error as Error).message);}finally{setSavingComplete(false)}};
  const retryProgress=()=>{void queueRef.current?.retry();};
  if(loadError)return <main className="studyShell"><Link className="textBtn" href="/">← Dashboard</Link><section className="panel"><p>{loadError}</p></section></main>;
  if(!data||!lesson)return <main className="studyShell"><Link className="textBtn" href="/">← Dashboard</Link><section className="panel">{data?"Lesson not found.":"Loading lesson…"}</section></main>;
  const externalUrl=videoId?`https://www.youtube.com/watch?v=${videoId}${currentTime>0?`&t=${Math.floor(currentTime)}s`:""}`:null;
  return <main className="studyShell">
    <header className="studyTop"><Link className="textBtn" href="/">← Dashboard</Link><span className="eyebrow">STUDY MODE</span><Link className="textBtn" href="/?tab=Course">Course</Link></header>
    <div className="studyTitle"><div><h1>{lesson.title}</h1><p>{lesson.playlist_title} · {lesson.section_title}</p></div><span className={`studyStatus status-${lesson.status}`}>{lesson.status.replace("_"," ")}</span></div>
    <section className="videoSection">
      {videoId?<div className="videoFrame"><div className="videoMount" ref={mountRef}/>{playerError&&<div className="playerFallback"><b>Embedded playback unavailable</b><p>{playerError}</p>{externalUrl&&<a className="secondary" href={externalUrl} target="_blank" rel="noreferrer">Open original video at {timeLabel(currentTime)} ↗</a>}</div>}</div>:<div className="videoFrame playerFallback"><b>No valid YouTube video is linked to this lesson.</b><p>Lesson notes and local study information are still available below.</p></div>}
      <div className="playerMeta"><div><b>{timeLabel(currentTime)}</b><span> / {duration>0?timeLabel(duration):"--:--"}</span>{duration>0&&<div className="playbackTrack"><i style={{width:`${Math.min(100,Math.max(0,100*currentTime/duration))}%`}}/></div>}</div><div className="playerStatus" aria-live="polite">{progressStatus==="saved"?"Progress saved":progressStatus==="saving"?"Saving progress…":progressStatus==="conflict"?"Progress conflict":"Unsaved progress"}{progressStatus==="unsaved"&&<button className="textBtn" onClick={retryProgress}>Retry</button>}</div></div>
      {resumeNotice&&resumeAt>0&&<p className="resumeNotice">{resumeNotice}</p>}{apiError&&<p className={progressStatus==="conflict"?"studyError":"unsavedNotice"} role="status">{apiError}{progressStatus==="conflict"&&<button className="textBtn" onClick={()=>window.location.reload()}>Reload saved position</button>}</p>}
      {ended&&<div className="endedNotice"><span>The video ended. Playback alone does not complete the lesson.</span><button className="primary" disabled={savingComplete||lesson.status==="completed"} onClick={()=>void markComplete()}>{lesson.status==="completed"||completeSaved?"Lesson completed":"Mark lesson complete"}</button><button className="textBtn" onClick={()=>{playerRef.current?.seekTo(0,true);setEnded(false)}}>Replay from start</button></div>}
      <div className="studyNav"><div>{previous&&<Link className="secondary" href={`/study/${previous.id}`}>← Previous lesson</Link>}</div><div>{next&&<Link className="secondary" href={`/study/${next.id}`}>Next lesson →</Link>}{lesson.status!=="completed"&&<button className="textBtn" disabled={savingComplete} onClick={()=>void markComplete()}>{completeSaved?"Completed ✓":"Mark complete"}</button>}{lesson.status==="completed"&&<span className="studyStatus status-completed">Completed ✓</span>}</div></div>
    </section>
    <section className="studyNotesSection"><div className="studySectionHeading"><div><span className="eyebrow">YOUR NOTES</span><h2>Notes for this lesson</h2></div><span className="muted">Saved locally to your learning database</span></div>{NOTE_FIELDS.map(field=><StudyNoteEditor key={field.key} lessonId={lessonId} field={field} note={data.notes.find(item=>item.lesson_id===lessonId&&item.title===`Study Mode: ${field.key}`) as StudyNote|undefined} playbackTime={currentTime}/>)}{otherNotes.length>0&&<div className="existingNotes"><h3>Previously saved notes</h3>{otherNotes.map(note=><article className="lessonNote" key={note.id}><small>{note.kind}{note.title?` · ${note.title}`:""}</small><p>{note.body}</p></article>)}</div>}</section>
    <footer className="studyFooter">{externalUrl&&<a className="textBtn" href={externalUrl} target="_blank" rel="noreferrer">Open on YouTube ↗</a>}<span>{duration>0?`${Math.round(100*currentTime/duration)}% through video · separate from lesson completion`:"Playback position is separate from lesson completion."}</span><Link className="textBtn" href={next?`/study/${next.id}`:"/"}>{next?"Continue to next lesson →":"Continue Learning"}</Link></footer>
  </main>;
}

function StudyNoteEditor({lessonId,field,note,playbackTime}:{lessonId:number;field:typeof NOTE_FIELDS[number];note?:StudyNote;playbackTime:number}){
  const initial=note?.body||"";const [value,setValue]=useState(initial),[status,setStatus]=useState("Saved");
  const valueRef=useRef(initial),savedRef=useRef(initial),noteIdRef=useRef<number|null>(note?.id??null),revisionRef=useRef(note?.revision??-1),runningRef=useRef(false),timerRef=useRef<number|null>(null),textareaRef=useRef<HTMLTextAreaElement>(null),statusRef=useRef(status);
  const draftKey=`decodebrain:study-note:${lessonId}:${field.key}`;
  const updateStatus=(text:string)=>{statusRef.current=text;setStatus(text);};
  const writeDraft=(body:string)=>{try{localStorage.setItem(draftKey,JSON.stringify({body,noteId:noteIdRef.current,expectedRevision:revisionRef.current}));}catch{/* retry protection is optional */}};
  const save=useCallback(async()=>{
    const body=valueRef.current;if(body===savedRef.current||runningRef.current)return;
    if(!body.trim()&&noteIdRef.current===null){updateStatus("Saved");return;}
    runningRef.current=true;updateStatus("Saving…");
    try{
      const response=await fetch("/api",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"studyNote",lessonId,field:field.key,body,noteId:noteIdRef.current,expectedRevision:revisionRef.current})});
      const result=await response.json();if(!response.ok){const error=new Error(result.error||"Could not save this note.") as Error&{status:number};error.status=response.status;throw error;}
      const saved=result.note as StudyNote;noteIdRef.current=saved.id;revisionRef.current=saved.revision;savedRef.current=body;
      if(valueRef.current===body){try{localStorage.removeItem(draftKey);}catch{}updateStatus("Saved");}
      else {writeDraft(valueRef.current);updateStatus("Saving…");}
    }catch(error){writeDraft(valueRef.current);updateStatus((error as Error&{status?:number}).status===409?"Changed elsewhere":"Unsaved — retry");}
    finally{runningRef.current=false;if(valueRef.current!==savedRef.current&&statusRef.current==="Saving…")void save();}
  },[draftKey,field.key,lessonId]);
  useEffect(()=>{
    valueRef.current=initial;savedRef.current=initial;noteIdRef.current=note?.id??null;revisionRef.current=note?.revision??-1;
    try{const raw=localStorage.getItem(draftKey);if(raw){const draft=JSON.parse(raw) as {body:string;noteId:number|null;expectedRevision:number};if(draft.noteId===noteIdRef.current&&draft.expectedRevision===revisionRef.current){valueRef.current=draft.body;setValue(draft.body);if(draft.body!==initial){updateStatus("Unsaved — retry");timerRef.current=window.setTimeout(()=>void save(),250);}}else localStorage.removeItem(draftKey);}}catch{/* ignore unavailable local storage */}
  },[initial,note?.id,note?.revision,draftKey,save]);
  useEffect(()=>()=>{if(timerRef.current!==null)window.clearTimeout(timerRef.current);if(valueRef.current!==savedRef.current){writeDraft(valueRef.current);void fetch("/api",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action:"studyNote",lessonId,field:field.key,body:valueRef.current,noteId:noteIdRef.current,expectedRevision:revisionRef.current}),keepalive:true}).catch(()=>{});}},[lessonId,field.key]);
  const change=(body:string)=>{valueRef.current=body;setValue(body);writeDraft(body);updateStatus("Unsaved");if(timerRef.current!==null)window.clearTimeout(timerRef.current);timerRef.current=window.setTimeout(()=>void save(),700);};
  const insertTimestamp=()=>{const stamp=timeLabel(playbackTime);const area=textareaRef.current;const from=area?.selectionStart??value.length,to=area?.selectionEnd??value.length;change(`${value.slice(0,from)}${stamp} — ${value.slice(to)}`);window.requestAnimationFrame(()=>{area?.focus();area?.setSelectionRange(from+stamp.length+3,from+stamp.length+3);});};
  return <div className={`studyNoteEditor ${field.key==="code"?"codeEditor":""}`}><label htmlFor={`study-note-${lessonId}-${field.key}`}><span>{field.label}</span><small className={`noteSaveStatus ${status.startsWith("Unsaved")||status==="Changed elsewhere"?"noteError":""}`} aria-live="polite">{status}</small></label><textarea ref={textareaRef} id={`study-note-${lessonId}-${field.key}`} value={value} onChange={event=>change(event.target.value)} placeholder={field.placeholder} rows={field.key==="notes"||field.key==="code"?5:3} spellCheck={field.key!=="code"}/>{field.key==="notes"&&<button type="button" className="textBtn timestampButton" onClick={insertTimestamp}>Add timestamp {timeLabel(playbackTime)}</button>}{status==="Changed elsewhere"&&<button className="textBtn" onClick={()=>window.location.reload()}>Reload latest note</button>}{status.startsWith("Unsaved")&&<button className="textBtn" onClick={()=>void save()}>Retry save</button>}</div>;
}
