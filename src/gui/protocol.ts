// Shared IPC/renderer protocol types. This module must have ZERO runtime
// imports so the preload build (CommonJS, standalone program) never pulls in
// backend code — otherwise tsc would emit CJS copies over the ESM dist output.

export interface ServiceState {
  running: boolean;
  obsConnected: boolean;
  obsMode: 'mock' | 'managed' | 'none';
  inGame: boolean;
  recording: boolean;
  sessionId: string | null;
  lolUrl: string;
  lastError: string | null;
  elevatedNote: string | null;
}

export interface ServiceGuiEvent {
  // 'library': sessions were created, finalized or deleted (data: LibraryChange); the renderer refetches the list.
  // 'storage': fresh StorageInfo in data (like 'state', not a log line).
  // 'setup': first-run OBS install progress (data: SetupProgress).
  // 'clip': a clip being made (data: ClipProgress); like 'setup', never a log line.
  kind: 'log' | 'phase' | 'game-start' | 'marker' | 'game-end' | 'state' | 'error' | 'library' | 'storage' | 'setup' | 'clip';
  message: string;
  at: string;
  data?: unknown;
}

/** One session in the Library list. */
/** What a recording's match was, as far as it's known. */
export interface MatchSummary {
  /** e.g. "Ranked Solo/Duo", "ARAM", "Arena"; null when unknown. */
  mode: string | null;
  result: 'win' | 'loss' | 'remake' | null;
  /** Arena: final placement, 1 to 8. */
  placement: number | null;
  champion: {
    key: string;
    name: string;
    /** lr-media:// URL of its icon, or null until the icon is downloaded. */
    iconUrl: string | null;
  } | null;
}

export interface LibrarySession {
  id: string;
  /** The name the user gave it; null shows the date. */
  title: string | null;
  startedAt: string;
  endedAt: string | null;
  durationSec: number | null;
  markerCount: number;
  hasVideo: boolean;
  videoBytes: number | null;
  kept: boolean;
  /** When the age limit removes it; null when kept or still recording. The size limit may remove it sooner. */
  expiresAt: string | null;
  /** partial: never finalized (the app stopped mid-match). */
  status: 'recording' | 'ready' | 'partial';
  match: MatchSummary;
}

export interface DeleteSessionsResult {
  deleted: string[];
  /** The ones that couldn't be deleted (still recording, a clip being cut, ...) and why. */
  failed: { id: string; error: string }[];
}

export interface SetupProgress {
  phase: 'copy' | 'download' | 'extract' | 'done' | 'error';
  receivedBytes?: number;
  totalBytes?: number;
  error?: string;
}

export interface LibraryChange {
  ids: string[];
  change: 'created' | 'finalized' | 'deleted' | 'updated';
}

/** ok: room for the next match. low: it may not fit. critical: recording stops. */
export type DiskLevel = 'ok' | 'low' | 'critical';

export interface StorageInfo {
  recordingsDir: string;
  /** Recordings that aren't kept: what the limits manage. */
  usedBytes: number;
  keptBytes: number;
  maxStorageBytes: number;
  maxAgeHours: number;
  /** Free and total space on the recordings drive; null if it can't be read. */
  freeBytes: number | null;
  diskBytes: number | null;
  /** Estimated size of one match, from past recordings. */
  matchBytes: number;
  level: DiskLevel;
  /** The disk fills before the size limit starts deleting. */
  limitExceedsDisk: boolean;
  checkedAt: string;
}

export interface SessionMarker extends MarkerData {
  /** Seconds from the start of the video. */
  videoTimeSec: number;
}

export interface SessionDetail extends LibrarySession {
  markers: SessionMarker[];
  /** lr-media:// URL of the video, or null when the session has none. */
  mediaUrl: string | null;
}

// Structural copy of lol Marker for the preload bridge (preload must not
// import ../lol/types.js: it carries runtime code that tsc would re-emit
// as CJS over the ESM dist output).
export interface MarkerData {
  seq: number;
  gameTime: number;
  wallTime: string;
  type: string;
  summary: string;
}

/** A clip: a part of a recording cut into its own video, kept until the user deletes it. */
export interface ClipSummary {
  id: string;
  title: string;
  createdAt: string;
  /** processing: being cut now (or queued). failed: see error. */
  status: 'processing' | 'ready' | 'failed';
  error: string | null;
  /** Where in the recording it was cut from, in seconds. */
  startSec: number;
  endSec: number;
  /** The requested length. The video may start up to a few seconds earlier (it starts on a keyframe). */
  durationSec: number;
  hasVideo: boolean;
  videoBytes: number | null;
  markerCount: number;
  /** lr-media:// URL of the thumbnail, or null when there is none (yet). */
  thumbUrl: string | null;
  source: {
    sessionId: string;
    startedAt: string;
    title: string | null;
  };
}

export interface ClipDetail extends ClipSummary {
  /** videoTimeSec counts from the requested start (startSec), not from the video's first frame. */
  markers: SessionMarker[];
  mediaUrl: string | null;
}

export interface CreateClipRequest {
  sessionId: string;
  startSec: number;
  endSec: number;
  title: string;
}

/** A clip being made. 'download' is the one-time ffmpeg download. */
export interface ClipProgress {
  id: string;
  phase: 'queued' | 'download' | 'cutting' | 'thumbnail' | 'done' | 'failed' | 'cancelled';
  /** 0..1 within the phase, when known. */
  fraction?: number;
  receivedBytes?: number;
  totalBytes?: number;
  error?: string;
}

export type FolderPurpose = 'recordings' | 'clips';

// Full settings shape (mirrors AppConfig + GUI additions). GuiSettings in
// settings.ts extends this so the preload bridge can type settings without
// importing backend modules.
export interface SettingsData {
  obsPort: number;
  obsExe?: string;
  obsCollection: string;
  obsProfile: string;
  obsScene: string;
  obsMonitor: number;
  obsVisible: boolean;
  mockObs: boolean;
  lolBaseUrl: string;
  inGamePollMs: number;
  outOfGamePollMs: number;
  stopDelaySec: number;
  outDir: string;
  launchAtLogin: boolean;
  autoStartWatching: boolean;
  /** Recordings that aren't kept are deleted this many hours after they end. */
  maxAgeHours: number;
  /** Recordings that aren't kept may use at most this many GB; the oldest are deleted first. */
  maxStorageGb: number;
  /** The "still running in the tray" notice was shown (once, on the first window close). */
  trayHintShown?: boolean;
  /** The welcome wizard was finished (or this install predates it). Until then the app doesn't start watching. */
  setupDone?: boolean;
  /** Where clips are saved. Separate from recordings: nothing here is ever deleted automatically. */
  clipsDir: string;
  /** Player keyboard shortcuts, by action (see src/shortcuts.ts); '' is unbound. */
  shortcuts: Record<string, string>;
}

/** The managed OBS for the welcome wizard: installed, or how its download is going. */
export interface ObsSetupStatus {
  installed: boolean;
  /** The current or last install attempt; null if none ran in this session. */
  progress: SetupProgress | null;
}

/** Game capture: OBS runs as admin through a scheduled task (see obs/elevated.ts). */
export interface GameCaptureStatus {
  /** Windows only. */
  supported: boolean;
  enabled: boolean;
  /** Set up with an older OBS than this app installs: turn it on again to update. */
  outdated: boolean;
  /** The admin copy of OBS. */
  obsDir: string;
}

/** The API the preload exposes as window.leagueRecorder. */
export interface RecorderApi {
  getSettings(): Promise<SettingsData>;
  saveSettings(s: SettingsData): Promise<SettingsData>;
  getState(): Promise<ServiceState>;
  getLogs(): Promise<ServiceGuiEvent[]>;
  getMarkers(): Promise<MarkerData[]>;
  start(): Promise<ServiceState>;
  stop(): Promise<ServiceState>;
  listSessions(): Promise<LibrarySession[]>;
  getSession(id: string): Promise<SessionDetail>;
  setKept(id: string, kept: boolean): Promise<LibrarySession>;
  /** Asks for confirmation in a native dialog; resolves false if the user cancels. */
  deleteSession(id: string): Promise<boolean>;
  /** Deletes several after one confirmation; null if the user cancels. */
  deleteSessions(ids: string[]): Promise<DeleteSessionsResult | null>;
  revealSession(id: string): Promise<void>;
  /** An empty title clears it (the date shows again). */
  renameSession(id: string, title: string): Promise<LibrarySession>;
  openRecordings(): Promise<string>;
  listClips(): Promise<ClipSummary[]>;
  getClip(id: string): Promise<ClipDetail>;
  /** Queues the clip and resolves at once; progress arrives as 'clip' events. Downloads ffmpeg the first time. */
  createClip(req: CreateClipRequest): Promise<ClipSummary>;
  /** Clips being made right now (or queued), for a window opened mid-way. */
  getClipJobs(): Promise<ClipProgress[]>;
  renameClip(id: string, title: string): Promise<ClipSummary>;
  /** Asks for confirmation; a clip still being made is cancelled instead. Resolves false if the user cancels. */
  deleteClip(id: string): Promise<boolean>;
  revealClip(id: string): Promise<void>;
  openClips(): Promise<string>;
  getStorage(): Promise<StorageInfo>;
  getGameCapture(): Promise<GameCaptureStatus>;
  /** Shows a Windows admin prompt; stops and restarts watching around the change. */
  setGameCapture(enabled: boolean): Promise<GameCaptureStatus>;
  /** Native folder picker; resolves null if cancelled. */
  pickFolder(current: string, purpose?: FolderPurpose): Promise<string | null>;
  getObsSetup(): Promise<ObsSetupStatus>;
  /** Starts the OBS download if it isn't installed (or the last try failed); resolves when it ends. */
  installObs(): Promise<ObsSetupStatus>;
  /** Ends the welcome wizard and starts watching. */
  finishSetup(): Promise<SettingsData>;
  onEvent(cb: (e: ServiceGuiEvent) => void): () => void;
  /** The window was closed to the tray (the page keeps running): playback should stop. */
  onWindowHidden(cb: () => void): () => void;
  /** The app's version, e.g. "0.4.1". */
  getVersion(): Promise<string>;
}
