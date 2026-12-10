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
  // 'library': a session was created or finalized; the renderer refetches the list.
  kind: 'log' | 'phase' | 'game-start' | 'marker' | 'game-end' | 'state' | 'error' | 'library';
  message: string;
  at: string;
  data?: unknown;
}

/** One session in the Library list. */
export interface LibrarySession {
  id: string;
  startedAt: string;
  endedAt: string | null;
  durationSec: number | null;
  markerCount: number;
  hasVideo: boolean;
  videoBytes: number | null;
  kept: boolean;
  /** When retention may remove it; null when kept or still recording. */
  expiresAt: string | null;
  /** partial: never finalized (the app stopped mid-match). */
  status: 'recording' | 'ready' | 'partial';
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
  /** Days before a session that isn't kept expires. */
  retentionDays: number;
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
  revealSession(id: string): Promise<void>;
  openRecordings(): Promise<string>;
  onEvent(cb: (e: ServiceGuiEvent) => void): () => void;
}
