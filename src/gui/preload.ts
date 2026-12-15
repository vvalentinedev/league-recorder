// Note: this file is compiled as CommonJS (tsconfig.preload.json) because
// Electron ignores "type": "module" for .js preloads — ESM output fails to load.
import { contextBridge, ipcRenderer } from 'electron';
import type { DeleteSessionsResult, GameCaptureStatus, ObsSetupStatus, RecorderApi, ServiceGuiEvent, SettingsData } from './protocol.js';

// Never hang silently if the main-process handler is missing: fail loudly after 10s.
// Deleting (and saving settings that delete) waits on a native confirmation dialog, so those get no timeout.
function withTimeout<T>(channel: string, p: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`IPC timeout on ${channel} — is the backend running?`)), 10000);
  });
  return Promise.race([p, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

const invoke = <T>(channel: string, ...args: unknown[]): Promise<T> =>
  withTimeout(channel, ipcRenderer.invoke(channel, ...args) as Promise<T>);

const api: RecorderApi = {
  getSettings: () => invoke('settings:get'),
  saveSettings: (s) => ipcRenderer.invoke('settings:save', s) as Promise<SettingsData>,
  getState: () => invoke('recorder:getState'),
  getLogs: () => invoke('recorder:getLogs'),
  getMarkers: () => invoke('recorder:getMarkers'),
  start: () => invoke('recorder:start'),
  stop: () => invoke('recorder:stop'),
  listSessions: () => invoke('library:list'),
  getSession: (id) => invoke('library:get', id),
  setKept: (id, kept) => invoke('library:setKept', id, kept),
  deleteSession: (id) => ipcRenderer.invoke('library:delete', id) as Promise<boolean>,
  // Waits on a native confirmation dialog: no timeout.
  deleteSessions: (ids) => ipcRenderer.invoke('library:deleteMany', ids) as Promise<DeleteSessionsResult | null>,
  revealSession: (id) => invoke('library:reveal', id),
  renameSession: (id, title) => invoke('library:rename', id, title),
  openRecordings: () => invoke('folder:openRecordings'),
  listClips: () => invoke('clips:list'),
  getClip: (id) => invoke('clips:get', id),
  createClip: (req) => invoke('clips:create', req),
  getClipJobs: () => invoke('clips:jobs'),
  renameClip: (id, title) => invoke('clips:rename', id, title),
  // Waits on a native confirmation dialog: no timeout.
  deleteClip: (id) => ipcRenderer.invoke('clips:delete', id) as Promise<boolean>,
  revealClip: (id) => invoke('clips:reveal', id),
  openClips: () => invoke('folder:openClips'),
  getStorage: () => invoke('library:storage'),
  getGameCapture: () => invoke('capture:status'),
  // Waits on the admin prompt and a copy of OBS: no timeout.
  setGameCapture: (enabled) => ipcRenderer.invoke('capture:set', enabled) as Promise<GameCaptureStatus>,
  // Both wait on the user (folder dialog) or a 180 MB download: no timeout.
  pickFolder: (current, purpose) => ipcRenderer.invoke('dialog:pickFolder', current, purpose) as Promise<string | null>,
  getObsSetup: () => invoke('setup:obs'),
  installObs: () => ipcRenderer.invoke('setup:installObs') as Promise<ObsSetupStatus>,
  finishSetup: () => invoke('setup:finish'),
  onEvent: (cb) => {
    const listener = (_e: unknown, ev: ServiceGuiEvent): void => cb(ev);
    ipcRenderer.on('recorder:event', listener as (...args: unknown[]) => void);
    return () => ipcRenderer.removeListener('recorder:event', listener as (...args: unknown[]) => void);
  },
  onWindowHidden: (cb) => {
    const listener = (): void => cb();
    ipcRenderer.on('window:hidden', listener);
    return () => ipcRenderer.removeListener('window:hidden', listener);
  },
  getVersion: () => invoke('app:version'),
};

contextBridge.exposeInMainWorld('leagueRecorder', api);
