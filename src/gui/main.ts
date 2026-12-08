import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { app, BrowserWindow, Tray, Menu, ipcMain, shell, dialog, nativeImage } from 'electron';
import { BackendService, type ServiceGuiEvent } from './service.js';
import { loadGuiSettings, saveGuiSettings, type GuiSettings } from './settings.js';
import { mergeRendererSettings, parseSessionDir } from './ipc-validate.js';

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
const service = new BackendService();
let settings: GuiSettings | null = null;
let quitting = false;

function settingsPath(): string {
  return join(app.getPath('userData'), 'settings.json');
}

function isBackground(): boolean {
  return process.argv.includes('--background') || process.argv.includes('--hidden') || app.getLoginItemSettings().wasOpenedAtLogin;
}

function wantsGui(): boolean {
  return process.argv.includes('--open-gui') || process.argv.includes('--gui');
}

function moduleDir(): string {
  return dirname(fileURLToPath(import.meta.url));
}

// Project root, invariant to how Electron was launched (`electron .` vs
// `electron dist/.../main.js` vs packaged). Walks up from this module until
// a directory containing package.json is found.
function findAppRoot(): string {
  let dir = moduleDir();
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(dir, 'package.json'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return app.getAppPath();
}

function resourceCandidates(rel: string): string[] {
  const root = findAppRoot();
  return [
    join(moduleDir(), 'renderer', rel),
    join(root, 'dist', 'src', 'gui', 'renderer', rel),
    join(root, 'src', 'gui', 'renderer', rel),
  ];
}

function resolveResource(rel: string): string | null {
  for (const c of resourceCandidates(rel)) if (existsSync(c)) return c;
  return null;
}

function preloadPath(): string {
  const adjacent = join(moduleDir(), 'preload.js');
  if (existsSync(adjacent)) return adjacent;
  const root = findAppRoot();
  const dist = join(root, 'dist', 'src', 'gui', 'preload.js');
  if (existsSync(dist)) return dist;
  return join(root, 'src', 'gui', 'preload.js');
}

// Writer (recorder) and reader (sessions list, open-folder) must agree.
// Relative outDir values are anchored at the project root, not CWD/appPath.
function resolveOutDir(): string {
  const raw = settings?.outDir ?? './recordings';
  return isAbsolute(raw) ? raw : resolve(findAppRoot(), raw);
}

async function createWindow(): Promise<BrowserWindow> {
  if (win && !win.isDestroyed()) {
    win.show();
    win.focus();
    return win;
  }
  win = new BrowserWindow({
    width: 980,
    height: 720,
    title: 'League Recorder',
    show: false,
    webPreferences: {
      preload: preloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  // The dashboard is a single local page: never navigate away or open new windows.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  const html = resolveResource('index.html');
  if (html) await win.loadFile(html);
  else await win.loadURL(`data:text/html,<h1>League Recorder</h1><p>renderer index.html not found</p>`);
  win.once('ready-to-show', () => win?.show());
  if (process.argv.includes('--devtools')) {
    win.webContents.openDevTools({ mode: 'detach' });
  }
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    win?.hide();
  });
  return win;
}

async function showWindow(): Promise<void> {
  await createWindow();
}

function trayLabel(): string {
  const s = service.getState();
  if (s.recording) return '● Recording';
  if (s.inGame) return 'In game';
  if (s.running) return 'Watching';
  return 'Idle';
}

function updateTray(): void {
  if (!tray) return;
  tray.setToolTip(`League Recorder — ${trayLabel()}`);
  tray.setContextMenu(buildMenu());
}

function buildMenu(): Menu {
  const s = service.getState();
  return Menu.buildFromTemplate([
    { label: `Status: ${trayLabel()}`, enabled: false },
    { type: 'separator' },
    { label: 'Open Dashboard', click: () => void showWindow() },
    s.running
      ? { label: 'Stop watching', click: () => void stopWatching() }
      : { label: 'Start watching', click: () => void startWatching(true) },
    {
      label: 'Open recordings folder',
      click: () => {
        const dir = resolveOutDir();
        void mkdir(dir, { recursive: true }).then(() => shell.openPath(dir));
      },
    },
    { type: 'separator' },
    {
      label: 'Launch at login',
      type: 'checkbox',
      checked: settings?.launchAtLogin ?? false,
      click: (item) => void setLaunchAtLogin(item.checked),
    },
    {
      label: 'Restart as admin (game capture)',
      visible: process.platform === 'win32',
      click: () => void restartAsAdmin(),
    },
    { type: 'separator' },
    {
      label: 'Quit',
      click: () => void quitApp(),
    },
  ]);
}

async function applyLoginItem(): Promise<void> {
  if (!settings) return;
  try {
    app.setLoginItemSettings({
      openAtLogin: settings.launchAtLogin,
      // Hidden start is driven by --background (openAsHidden was macOS-only and removed in Electron 3x+).
      args: ['--background'],
    });
  } catch {
    /* noop on platforms without support */
  }
}

async function setLaunchAtLogin(enabled: boolean): Promise<void> {
  if (!settings) return;
  settings = { ...settings, launchAtLogin: enabled };
  await saveGuiSettings(settingsPath(), settings);
  await applyLoginItem();
  updateTray();
  win?.webContents.send('recorder:event', {
    kind: 'log',
    message: `launch at login ${enabled ? 'enabled' : 'disabled'}`,
    at: new Date().toISOString(),
  } satisfies ServiceGuiEvent);
}

async function startWatching(manual = false): Promise<void> {
  if (!settings || service.isRunning()) {
    updateTray();
    return;
  }
  try {
    await service.start(settings);
  } catch (err) {
    // Boot-time auto-start failures surface in status/log only — no modal on every launch.
    if (manual) {
      await dialog.showMessageBox({
        type: 'error',
        title: 'League Recorder — failed to start',
        message: (err as Error).message,
      });
    }
  }
  updateTray();
}

async function stopWatching(): Promise<void> {
  await service.stop();
  updateTray();
}

async function restartAsAdmin(): Promise<void> {
  if (process.platform !== 'win32') return;
  const { spawn } = await import('node:child_process');
  const exe = process.execPath;
  const args = process.argv.slice(1);
  try {
    spawn('powershell', ['-Command', `Start-Process "${exe}" '${args.join(' ')}' -Verb RunAs`], {
      detached: true,
      stdio: 'ignore',
    });
    await quitApp();
  } catch (err) {
    await dialog.showMessageBox({ type: 'error', title: 'Restart failed', message: (err as Error).message });
  }
}

async function quitApp(): Promise<void> {
  quitting = true;
  await service.stop().catch(() => undefined);
  app.quit();
}

interface SessionSummary {
  id: string;
  dir: string;
  markerCount: number;
  startedAt?: string;
  endedAt?: string;
  videoFile?: string;
}

async function listSessions(): Promise<SessionSummary[]> {
  const outDir = resolveOutDir();
  const entries = await readdir(outDir).catch(() => [] as string[]);
  const out: SessionSummary[] = [];
  for (const e of entries) {
    const dir = join(outDir, e);
    const st = await stat(dir).catch(() => null);
    if (!st?.isDirectory()) continue;
    const metaRaw = await readFile(join(dir, 'meta.json'), 'utf8').catch(() => null);
    if (metaRaw) {
      try {
        const m = JSON.parse(metaRaw) as Record<string, unknown>;
        out.push({
          id: String(m['id'] ?? e),
          dir,
          markerCount: Number(m['markerCount'] ?? 0),
          startedAt: typeof m['startedAt'] === 'string' ? m['startedAt'] : undefined,
          endedAt: typeof m['endedAt'] === 'string' ? m['endedAt'] : undefined,
          videoFile: typeof m['videoFile'] === 'string' ? m['videoFile'] : undefined,
        });
        continue;
      } catch {
        /* fall through */
      }
    }
    out.push({ id: e, dir, markerCount: 0 });
  }
  out.sort((a, b) => (a.id < b.id ? 1 : -1));
  return out.slice(0, 50);
}

function setupIpc(): void {
  ipcMain.handle('settings:get', () => settings);
  ipcMain.handle('settings:save', async (_e, next: unknown) => {
    if (!settings) throw new Error('settings not loaded yet');
    // Only dashboard-editable fields are accepted; obsExe & co. stay as they are.
    settings = mergeRendererSettings(settings, next);
    if (!isAbsolute(settings.outDir)) settings.outDir = resolve(findAppRoot(), settings.outDir);
    await saveGuiSettings(settingsPath(), settings);
    await applyLoginItem();
    updateTray();
    return settings;
  });
  ipcMain.handle('recorder:getState', () => service.getState());
  ipcMain.handle('recorder:getLogs', () => service.getLogs());
  ipcMain.handle('recorder:getMarkers', () => service.getMarkers());
  ipcMain.handle('recorder:start', async () => {
    await startWatching(true);
    return service.getState();
  });
  ipcMain.handle('recorder:stop', async () => {
    await stopWatching();
    return service.getState();
  });
  ipcMain.handle('sessions:list', () => listSessions());
  ipcMain.handle('session:open', async (_e, dir: unknown) => {
    // shell.openPath also *executes* files, so only session folders are allowed.
    const abs = parseSessionDir(dir, resolveOutDir());
    const st = await stat(abs).catch(() => null);
    if (!st?.isDirectory()) throw new Error('Session folder not found');
    return shell.openPath(abs);
  });
  ipcMain.handle('folder:openRecordings', async () => {
    const dir = resolveOutDir();
    await mkdir(dir, { recursive: true });
    return shell.openPath(dir);
  });
  ipcMain.handle('app:showHelp', async () => {
    await shell.openExternal(pathToFileURL(resolveResource('index.html') ?? '').toString());
  });
}

function setupTray(): void {
  const iconPath = resolveResource('tray.png') ?? resolveResource('icon.png');
  const icon = iconPath ? nativeImage.createFromPath(iconPath) : undefined;
  tray = new Tray(icon ?? nativeImage.createEmpty());
  tray.setToolTip('League Recorder');
  tray.setContextMenu(buildMenu());
  tray.on('click', () => void showWindow());
  tray.on('double-click', () => void showWindow());
}

async function boot(): Promise<void> {
  await app.whenReady();
  settings = await loadGuiSettings(settingsPath());
  if (!isAbsolute(settings.outDir)) settings.outDir = resolve(findAppRoot(), settings.outDir);
  await applyLoginItem();
  setupIpc();
  setupTray();
  service.onEvent((e) => {
    win?.webContents.send('recorder:event', e);
    if (e.kind === 'state' || e.kind === 'phase' || e.kind === 'game-start' || e.kind === 'game-end') updateTray();
  });

  if (settings.autoStartWatching) await startWatching();
  else updateTray();

  if (!isBackground() || wantsGui()) await showWindow();

  app.on('activate', () => void showWindow());
  app.on('window-all-closed', () => {
    // Background-first: closing the dashboard never quits; tray keeps running.
  });
  app.on('before-quit', () => {
    quitting = true;
  });
}

if (gotLock) {
  app.on('second-instance', () => void showWindow());
  void boot();
}
