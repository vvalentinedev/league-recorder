import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DEFAULT_SHORTCUTS, sanitizeShortcuts } from '../shortcuts.js';
import type { SettingsData } from './protocol.js';

export type GuiSettings = SettingsData;

export const MAX_AGE_HOURS = 24 * 365;
export const MAX_STORAGE_GB = 100_000;

const clampInt = (n: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(n)));

export function defaultGuiSettings(overrides: Partial<GuiSettings> = {}): GuiSettings {
  return {
    obsPort: 4455,
    obsExe: undefined,
    obsCollection: 'League Recorder',
    obsProfile: 'League Recorder',
    obsScene: 'League Recorder',
    obsMonitor: -1,
    obsVisible: false,
    mockObs: false,
    lolBaseUrl: 'https://127.0.0.1:2999',
    inGamePollMs: 1000,
    outOfGamePollMs: 5000,
    stopDelaySec: 0,
    outDir: './recordings',
    launchAtLogin: true,
    autoStartWatching: true,
    maxAgeHours: 48,
    maxStorageGb: 50,
    clipsDir: './clips',
    shortcuts: { ...DEFAULT_SHORTCUTS },
    ...overrides,
  };
}

function sanitize(raw: Partial<GuiSettings>, d: GuiSettings = defaultGuiSettings()): GuiSettings {
  const num = (v: unknown, fallback: number): number => {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  };
  return {
    obsPort: num(raw.obsPort, d.obsPort),
    obsExe: typeof raw.obsExe === 'string' && raw.obsExe.length ? raw.obsExe : undefined,
    obsCollection: typeof raw.obsCollection === 'string' && raw.obsCollection ? raw.obsCollection : d.obsCollection,
    obsProfile: typeof raw.obsProfile === 'string' && raw.obsProfile ? raw.obsProfile : d.obsProfile,
    obsScene: typeof raw.obsScene === 'string' && raw.obsScene ? raw.obsScene : d.obsScene,
    obsMonitor: num(raw.obsMonitor, d.obsMonitor),
    obsVisible: Boolean(raw.obsVisible),
    mockObs: Boolean(raw.mockObs),
    lolBaseUrl: typeof raw.lolBaseUrl === 'string' && raw.lolBaseUrl ? raw.lolBaseUrl : d.lolBaseUrl,
    inGamePollMs: num(raw.inGamePollMs, d.inGamePollMs),
    outOfGamePollMs: num(raw.outOfGamePollMs, d.outOfGamePollMs),
    stopDelaySec: num(raw.stopDelaySec, d.stopDelaySec),
    outDir: typeof raw.outDir === 'string' && raw.outDir ? raw.outDir : d.outDir,
    launchAtLogin: raw.launchAtLogin === undefined ? d.launchAtLogin : Boolean(raw.launchAtLogin),
    autoStartWatching: raw.autoStartWatching === undefined ? true : Boolean(raw.autoStartWatching),
    maxAgeHours: clampInt(num(raw.maxAgeHours, d.maxAgeHours), 1, MAX_AGE_HOURS),
    maxStorageGb: clampInt(num(raw.maxStorageGb, d.maxStorageGb), 1, MAX_STORAGE_GB),
    trayHintShown: Boolean(raw.trayHintShown),
    // Settings saved before the wizard existed: that install is already set up.
    setupDone: raw.setupDone === undefined ? true : Boolean(raw.setupDone),
    clipsDir: typeof raw.clipsDir === 'string' && raw.clipsDir ? raw.clipsDir : d.clipsDir,
    shortcuts: sanitizeShortcuts(raw.shortcuts),
  };
}

/** `defaults` fill in whatever the file doesn't set (or everything, on first run). */
export async function loadGuiSettings(filePath: string, defaults: GuiSettings = defaultGuiSettings()): Promise<GuiSettings> {
  try {
    // Editors such as Notepad may save a byte-order mark, which JSON.parse rejects.
    const raw = (await readFile(filePath, 'utf8')).replace(/^\uFEFF/, '');
    return sanitize(JSON.parse(raw) as Partial<GuiSettings>, defaults);
  } catch {
    return defaults;
  }
}

export async function saveGuiSettings(filePath: string, settings: GuiSettings): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, JSON.stringify(sanitize(settings), null, 2));
}

export function settingsFileName(): string {
  return join('league-recorder', 'settings.json');
}
