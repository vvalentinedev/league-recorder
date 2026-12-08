// Note: this file is compiled as CommonJS (tsconfig.preload.json) because
// Electron ignores "type": "module" for .js preloads — ESM output fails to load.
import { contextBridge, ipcRenderer } from 'electron';
import type {
  MarkerData,
  ServiceGuiEvent,
  ServiceState,
  SessionSummary,
  SettingsData,
} from './protocol.js';

// Never hang silently if the main-process handler is missing: fail loudly after 10s.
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

const api = {
  getSettings: (): Promise<SettingsData> => invoke('settings:get'),
  saveSettings: (s: SettingsData): Promise<SettingsData> => invoke('settings:save', s),
  getState: (): Promise<ServiceState> => invoke('recorder:getState'),
  getLogs: (): Promise<ServiceGuiEvent[]> => invoke('recorder:getLogs'),
  getMarkers: (): Promise<MarkerData[]> => invoke('recorder:getMarkers'),
  start: (): Promise<ServiceState> => invoke('recorder:start'),
  stop: (): Promise<ServiceState> => invoke('recorder:stop'),
  listSessions: (): Promise<SessionSummary[]> => invoke('sessions:list'),
  openSession: (dir: string): Promise<string> => invoke('session:open', dir),
  openRecordings: (): Promise<string> => invoke('folder:openRecordings'),
  onEvent: (cb: (e: ServiceGuiEvent) => void): (() => void) => {
    const listener = (_e: unknown, ev: ServiceGuiEvent): void => cb(ev);
    ipcRenderer.on('recorder:event', listener as (...args: unknown[]) => void);
    return () => ipcRenderer.removeListener('recorder:event', listener as (...args: unknown[]) => void);
  },
};

export type GuiApi = typeof api;

contextBridge.exposeInMainWorld('leagueRecorder', api);
