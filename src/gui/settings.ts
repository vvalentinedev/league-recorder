import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { SettingsData } from './protocol.js';

export type GuiSettings = SettingsData;

export function defaultGuiSettings(): GuiSettings {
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
    launchAtLogin: false,
    autoStartWatching: true,
    retentionDays: 7,
  };
}

function sanitize(raw: Partial<GuiSettings>): GuiSettings {
  const d = defaultGuiSettings();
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
    launchAtLogin: Boolean(raw.launchAtLogin),
    autoStartWatching: raw.autoStartWatching === undefined ? true : Boolean(raw.autoStartWatching),
    retentionDays: Math.min(365, Math.max(1, Math.round(num(raw.retentionDays, d.retentionDays)))),
  };
}

export async function loadGuiSettings(filePath: string): Promise<GuiSettings> {
  try {
    const raw = await readFile(filePath, 'utf8');
    return sanitize(JSON.parse(raw) as Partial<GuiSettings>);
  } catch {
    return defaultGuiSettings();
  }
}

export async function saveGuiSettings(filePath: string, settings: GuiSettings): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, JSON.stringify(sanitize(settings), null, 2));
}

export function settingsFileName(): string {
  return join('league-recorder', 'settings.json');
}
