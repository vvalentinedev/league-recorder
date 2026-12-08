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
  kind: 'log' | 'phase' | 'game-start' | 'marker' | 'game-end' | 'state' | 'error';
  message: string;
  at: string;
  data?: unknown;
}

export interface SessionSummary {
  id: string;
  dir: string;
  markerCount: number;
  startedAt?: string;
  endedAt?: string;
  videoFile?: string;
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
}
