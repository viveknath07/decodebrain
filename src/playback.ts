export interface PlayerPort {
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): number;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
}

export interface PlaybackRequest {
  lessonId: number;
  positionSeconds: number;
  expectedRevision: number;
}

export interface PlaybackResponse {
  positionSeconds: number;
  revision: number;
}

export type PlaybackStatus = "saved" | "saving" | "unsaved" | "conflict";
export interface DraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface LocalDraft extends PlaybackRequest { sequence: number }
export type PlaybackTransport = (request: PlaybackRequest) => Promise<PlaybackResponse>;

/** Per-lesson, serialized optimistic writer. A stale revision can never overwrite a newer save. */
export class PlaybackSaveQueue {
  private revision: number;
  private persistedPosition: number;
  private pending: LocalDraft | null = null;
  private running: Promise<void> | null = null;
  private sequence = 0;
  private readonly key: string;
  readonly lessonId: number;
  private readonly transport: PlaybackTransport;
  private readonly storage?: DraftStorage;
  private readonly onStatus: (status: PlaybackStatus, message?: string) => void;
  private readonly minimumDeltaSeconds: number;

  constructor(lessonId: number, positionSeconds: number, revision: number, transport: PlaybackTransport, storage?: DraftStorage, onStatus: (status: PlaybackStatus, message?: string) => void = () => {}, minimumDeltaSeconds = 2) {
    this.lessonId = lessonId;
    this.revision = revision;
    this.persistedPosition = positionSeconds;
    this.transport = transport;
    this.storage = storage;
    this.onStatus = onStatus;
    this.minimumDeltaSeconds = minimumDeltaSeconds;
    this.key = `decodebrain:playback:${lessonId}`;
  }

  static readDraft(storage: DraftStorage | undefined, lessonId: number, currentRevision: number): LocalDraft | null {
    if (!storage) return null;
    try {
      const raw = storage.getItem(`decodebrain:playback:${lessonId}`);
      if (!raw) return null;
      const draft = JSON.parse(raw) as LocalDraft;
      if (draft.lessonId !== lessonId || draft.expectedRevision !== currentRevision || !Number.isFinite(draft.positionSeconds)) return null;
      return draft;
    } catch { return null; }
  }

  get savedPosition(): number { return this.persistedPosition; }
  get currentRevision(): number { return this.revision; }
  get hasUnsavedProgress(): boolean { return this.pending !== null; }

  save(positionSeconds: number, force = false): Promise<void> {
    if (!Number.isFinite(positionSeconds) || positionSeconds < 0) return Promise.resolve();
    const baseline = this.pending?.positionSeconds ?? this.persistedPosition;
    if (!force && Math.abs(positionSeconds - baseline) < this.minimumDeltaSeconds) return Promise.resolve();
    this.pending = { lessonId: this.lessonId, positionSeconds: Math.round(positionSeconds), expectedRevision: this.revision, sequence: ++this.sequence };
    this.storeDraft(this.pending);
    this.onStatus("saving");
    if (!this.running) this.running = this.drain();
    return this.running;
  }

  retry(): Promise<void> {
    if (!this.pending || this.running) return this.running ?? Promise.resolve();
    this.pending.expectedRevision = this.revision;
    this.onStatus("saving");
    this.running = this.drain();
    return this.running;
  }

  /** Best-effort unload path; routine saves still use acknowledged fetch requests. */
  pageHide(positionSeconds: number, send: (request: PlaybackRequest) => boolean): boolean {
    if (!Number.isFinite(positionSeconds) || positionSeconds < 0) return false;
    const draft = { lessonId: this.lessonId, positionSeconds: Math.round(positionSeconds), expectedRevision: this.revision, sequence: ++this.sequence };
    this.pending = draft;
    this.storeDraft(draft);
    return send({ lessonId: draft.lessonId, positionSeconds: draft.positionSeconds, expectedRevision: draft.expectedRevision });
  }

  private storeDraft(draft: LocalDraft): void {
    try { this.storage?.setItem(this.key, JSON.stringify(draft)); } catch { /* server persistence remains primary */ }
  }

  private clearDraft(sequence: number): void {
    try {
      const current = this.storage?.getItem(this.key);
      if (current && (JSON.parse(current) as LocalDraft).sequence === sequence) this.storage?.removeItem(this.key);
    } catch { /* storage is only a retry aid */ }
  }

  private async drain(): Promise<void> {
    try {
      while (this.pending) {
        const request = this.pending;
        this.pending = null;
        request.expectedRevision = this.revision;
        try {
          const result = await this.transport({ lessonId: this.lessonId, positionSeconds: request.positionSeconds, expectedRevision: request.expectedRevision });
          this.revision = result.revision;
          this.persistedPosition = result.positionSeconds;
          this.clearDraft(request.sequence);
          const queued = this.pending as LocalDraft | null;
          if (!queued) this.onStatus("saved");
          else { queued.expectedRevision = this.revision; this.storeDraft(queued); }
        } catch (error) {
          this.pending ??= request;
          this.storeDraft(this.pending);
          const conflict = (error as { status?: number }).status === 409;
          this.onStatus(conflict ? "conflict" : "unsaved", (error as Error).message);
          break;
        }
      }
    } finally {
      this.running = null;
    }
  }
}

/** Coordinates player events with the writer; restoration happens only once after ready. */
export class StudyPlaybackController {
  private player: PlayerPort | null = null;
  private restored = false;
  private endedState = false;

  private readonly writer: Pick<PlaybackSaveQueue, "save" | "pageHide">;
  readonly resumeAt: number;
  constructor(writer: Pick<PlaybackSaveQueue, "save" | "pageHide">, resumeAt: number) { this.writer=writer; this.resumeAt=resumeAt; }

  ready(player: PlayerPort): boolean {
    this.player = player;
    if (this.restored) return false;
    this.restored = true;
    if (!Number.isFinite(this.resumeAt) || this.resumeAt < 1) return false;
    player.seekTo(this.resumeAt, true);
    return true;
  }

  stateChanged(state: number): void {
    if (state === 0) {
      this.endedState = true;
      void this.saveCurrent(true);
    } else if (state === 2) {
      void this.saveCurrent(true);
    } else if (state === 1) this.endedState = false;
  }

  tick(): void {
    if (this.player?.getPlayerState() === 1) void this.saveCurrent(false);
  }

  pause(): void { void this.saveCurrent(true); }
  ended(): void { this.endedState = true; void this.saveCurrent(true); }
  get didEnd(): boolean { return this.endedState; }
  get currentTime(): number { return this.readTime(); }
  get duration(): number { return this.player?.getDuration() ?? 0; }
  get percent(): number { const d = this.duration; return d > 0 ? Math.max(0, Math.min(100, 100 * this.currentTime / d)) : 0; }

  pageHide(send: (request: PlaybackRequest) => boolean): boolean {
    const time = this.readTime();
    return time > 0 ? this.writer.pageHide(time, send) : false;
  }

  private readTime(): number {
    if (!this.player) return 0;
    const time = this.player.getCurrentTime();
    return Number.isFinite(time) && time >= 0 ? time : 0;
  }

  private saveCurrent(force: boolean): Promise<void> {
    const time = this.readTime();
    return time > 0 ? this.writer.save(time, force) : Promise.resolve();
  }
}
