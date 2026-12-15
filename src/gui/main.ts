import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, Tray, Menu, ipcMain, shell, dialog, nativeImage, Notification } from 'electron';
import { z } from 'zod';
import {
  deleteSession,
  getSession,
  listSessions,
  sessionDir,
  setKept,
  setTitle,
  type LibraryOptions,
} from '../core/media/library.js';
import { CLIP_VIDEO, clipDir, deleteClip, getClip, listClips, renameClip } from '../core/media/clips.js';
import { FFMPEG_VERSION, ffmpegExeIn, installFfmpeg, isFfmpegInstalled } from '../core/media/ffmpeg.js';
import type { DownloadProgress } from '../download.js';
import { Clipper } from './clipper.js';
import { GB, planCleanup, type StoragePolicy } from '../core/media/storage.js';
import type { DiskSpaceReader } from '../core/media/housekeeping.js';
import { Housekeeper, gb } from './housekeeper.js';
import type { ClipProgress, DeleteSessionsResult, GameCaptureStatus, LibraryChange, ObsSetupStatus, SetupProgress } from './protocol.js';
import { BackendService, type ServiceGuiEvent } from './service.js';
import { defaultGuiSettings, loadGuiSettings, saveGuiSettings, type GuiSettings } from './settings.js';
import { APP, ffmpegDir, localDataDir, logsDir, obsDir, PROFILE_ENV, userDataDir } from '../app-paths.js';
import { OBS_VERSION, installObs, isObsInstalled } from '../obs/install.js';
import { defaultPassword, pickPort, prepareObsHome, vendorObsDir } from '../obs/manager.js';
import {
  disableScript,
  elevatedObsDir,
  enableScript,
  isTaskOutdated,
  readUsableTask,
  runElevated,
  taskInstall,
} from '../obs/elevated.js';
import { startFileLog } from './file-log.js';
import { CreateClipSchema, SessionIdsSchema, TitleSchema, mergeRendererSettings, parseArg } from './ipc-validate.js';
import { handleMediaProtocol, registerMediaScheme } from './media-protocol.js';
import { MatchUpdater } from './match-updater.js';
import { ChampionAssets } from '../lol/ddragon.js';
import { LcuClient, gameLogsDir, leagueInstallDir } from '../lol/lcu.js';

/** Windows ties notifications to this id; the Start menu shortcut carries the same one. */
const APP_USER_MODEL_ID = APP.id;

// Setup.exe's build is named "League Recorder"; keep settings where the npm install has them.
// A dev build gets its own folder, so it also gets its own single-instance lock (see app-paths.ts).
app.setPath('userData', userDataDir());
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else startFileLog(logsDir());
registerMediaScheme();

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

// The renderer is built by Vite into dist/renderer (see vite.config.ts).
function resolveResource(rel: string): string | null {
  const p = join(findAppRoot(), 'dist', 'renderer', rel);
  return existsSync(p) ? p : null;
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
function resolveDir(raw: string): string {
  return isAbsolute(raw) ? raw : resolve(findAppRoot(), raw);
}

function resolveOutDir(): string {
  return resolveDir(settings?.outDir ?? './recordings');
}

function resolveClipsDir(): string {
  return resolveDir(settings?.clipsDir ?? './clips');
}

async function createWindow(): Promise<BrowserWindow> {
  if (win && !win.isDestroyed()) {
    win.show();
    win.focus();
    return win;
  }
  win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 560,
    title: APP.displayName,
    backgroundColor: '#16181c',
    autoHideMenuBar: true,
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
  // Keep "(dev)" in the title bar: the page's own <title> would replace it.
  if (APP.dev) win.on('page-title-updated', (e) => e.preventDefault());
  const html = resolveResource('index.html');
  if (html) await win.loadFile(html);
  else await win.loadURL(`data:text/html,<h1>${APP.displayName}</h1><p>renderer not built: run npm run build</p>`);
  win.once('ready-to-show', () => win?.show());
  if (process.argv.includes('--devtools')) {
    win.webContents.openDevTools({ mode: 'detach' });
  }
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    win?.hide();
    // The page keeps running in the tray: don't let a video play on unseen.
    win?.webContents.send('window:hidden');
    void showTrayHintOnce();
  });
  return win;
}

async function showWindow(): Promise<void> {
  await createWindow();
}

/** First close: closing the window doesn't quit, say where the app went. */
async function showTrayHintOnce(): Promise<void> {
  if (!settings || settings.trayHintShown) return;
  settings = { ...settings, trayHintShown: true };
  await saveGuiSettings(settingsPath(), settings).catch(() => undefined);
  notify(
    `${APP.displayName} is still running`,
    'It keeps recording your matches from the tray. Click the tray icon to open it, or right-click it to quit.',
  );
}

function startMenuShortcutPath(): string {
  return join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'League Recorder.lnk');
}

/**
 * npm installs only a terminal command: the shortcut lets people find the app
 * in the Start menu. Created on first run; afterwards only kept pointing at
 * this install (so deleting it sticks). Setup.exe makes its own.
 */
function syncStartMenuShortcut(create: boolean): void {
  // A dev build would repoint the installed app's shortcut at the checkout.
  if (process.platform !== 'win32' || app.isPackaged || APP.dev) return;
  const file = startMenuShortcutPath();
  const exists = existsSync(file);
  if (!exists && !create) return;
  const ok = shell.writeShortcutLink(file, exists ? 'replace' : 'create', {
    target: process.execPath,
    // Unpackaged (npm install), electron.exe needs the app folder.
    args: app.isPackaged ? '' : `"${app.getAppPath()}"`,
    description: 'Records your League of Legends matches',
    icon: process.execPath,
    iconIndex: 0,
    appUserModelId: APP_USER_MODEL_ID,
  });
  if (!ok) console.warn(`[gui] could not write the Start menu shortcut ${file}`);
  else if (!exists) console.log(`[gui] Start menu shortcut -> ${file}`);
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
  tray.setToolTip(`${APP.displayName} — ${trayLabel()}`);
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
    { label: 'Open logs folder', click: () => void shell.openPath(logsDir()) },
    { type: 'separator' },
    {
      label: APP.dev ? 'Launch at login (off in dev builds)' : 'Launch at login',
      type: 'checkbox',
      enabled: !APP.dev,
      checked: !APP.dev && (settings?.launchAtLogin ?? false),
      click: (item) => void setLaunchAtLogin(item.checked),
    },
    { type: 'separator' },
    {
      label: 'Quit',
      click: () => void quitApp(),
    },
  ]);
}

async function applyLoginItem(): Promise<void> {
  // The login entry is named "League Recorder" whichever build writes it: a dev
  // build would replace (or delete) the installed app's.
  if (!settings || APP.dev) return;
  try {
    app.setLoginItemSettings({
      openAtLogin: settings.launchAtLogin,
      name: 'League Recorder',
      path: process.execPath,
      // Unpackaged (npm install), process.execPath is electron.exe: it needs the app folder too.
      // Hidden start is driven by --background (openAsHidden was macOS-only and removed in Electron 3x+).
      args: app.isPackaged ? ['--background'] : [app.getAppPath(), '--background'],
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
    // Game capture on: OBS runs as admin from Program Files, no local copy needed.
    const elevated = settings.mockObs || settings.obsExe ? null : await readUsableTask();
    if (!elevated) await ensureObs();
    // An obsExe override (debug) keeps that OBS's own folder.
    await service.start(settings, { obsDir: settings.obsExe ? undefined : obsDir(), elevated });
  } catch (err) {
    console.error(`[gui] start failed: ${(err as Error).message}`);
    // Boot-time auto-start failures surface in status/log only — no modal on every launch.
    if (manual) {
      await dialog.showMessageBox({
        type: 'error',
        title: `${APP.displayName} — failed to start`,
        message: (err as Error).message,
      });
    }
  }
  updateTray();
}

let lastSetup: SetupProgress | null = null;

/** Goes to the window only: progress ticks would flood the log buffer. */
function sendSetup(data: SetupProgress): void {
  lastSetup = data;
  win?.webContents.send('recorder:event', {
    kind: 'setup',
    message: `OBS setup: ${data.phase}`,
    at: new Date().toISOString(),
    data,
  } satisfies ServiceGuiEvent);
}

let obsInstall: Promise<void> | null = null;

/** First run: install the managed OBS into the app's data folder. `force`: even in mock/override mode. */
function ensureObs(force = false): Promise<void> {
  if (!settings || isObsInstalled(obsDir())) return Promise.resolve();
  if (!force && (settings.mockObs || settings.obsExe)) return Promise.resolve();
  obsInstall ??= (async () => {
    const vendor = vendorObsDir();
    const localCopy = isObsInstalled(vendor) ? vendor : undefined;
    const log = (message: string, kind: ServiceGuiEvent['kind'] = 'log') =>
      service.emitEvent({ kind, message: `[setup] ${message}`, at: new Date().toISOString() });
    log(localCopy ? `copying OBS from ${localCopy} to ${obsDir()}` : `downloading OBS ${OBS_VERSION} (about 180 MB) to ${obsDir()}`);
    try {
      await installObs(obsDir(), { localCopy, onProgress: sendSetup });
      log('OBS installed');
    } catch (err) {
      const message = (err as Error).message;
      sendSetup({ phase: 'error', error: message });
      log(`OBS setup failed: ${message}`, 'error');
      service.reportError(`OBS setup failed: ${message.split('\n')[0]}`);
      throw new Error(`OBS setup failed: ${message}`, { cause: err });
    } finally {
      obsInstall = null;
    }
  })();
  return obsInstall;
}

function obsSetupStatus(): ObsSetupStatus {
  return { installed: isObsInstalled(obsDir()), progress: lastSetup };
}

/** The welcome wizard is done: from now on the app watches on its own. */
async function finishSetup(): Promise<GuiSettings> {
  if (!settings) throw new Error('settings not loaded yet');
  if (!settings.setupDone) {
    settings = { ...settings, setupDone: true };
    await saveGuiSettings(settingsPath(), settings);
  }
  void startWatching(true);
  return settings;
}

async function stopWatching(): Promise<void> {
  await service.stop();
  updateTray();
}

/** The admin OBS's WebSocket port is fixed at setup; start the search away from OBS's default 4455. */
const ELEVATED_PORT_FROM = 4466;

async function gameCaptureStatus(): Promise<GameCaptureStatus> {
  const supported = process.platform === 'win32';
  const task = supported ? await readUsableTask() : null;
  return {
    supported,
    enabled: task !== null,
    outdated: task !== null && isTaskOutdated(task, OBS_VERSION),
    obsDir: task ? taskInstall(task).obsDir : elevatedObsDir(),
  };
}

let captureChange: Promise<GameCaptureStatus> | null = null;

function setGameCapture(enabled: boolean): Promise<GameCaptureStatus> {
  captureChange ??= changeGameCapture(enabled).finally(() => {
    captureChange = null;
  });
  return captureChange;
}

/**
 * Turning game capture on copies OBS (with our scenes and settings) into
 * Program Files and registers the task that runs it as admin; off removes
 * both. Either way: one Windows admin prompt.
 */
async function changeGameCapture(enabled: boolean): Promise<GameCaptureStatus> {
  if (process.platform !== 'win32' || !settings) throw new Error('Game capture setup is only available on Windows.');
  if (service.activeSessionId() !== null) throw new Error('A match is being recorded: change this after it ends.');
  const s = settings;
  const log = (message: string) => service.emitEvent({ kind: 'log', message: `[game capture] ${message}`, at: new Date().toISOString() });
  const resultFile = join(logsDir(), 'game-capture-setup.txt');
  const wasRunning = service.isRunning();
  await service.stop();
  try {
    if (enabled) {
      await ensureObs(true);
      const { port } = await pickPort(ELEVATED_PORT_FROM);
      const password = defaultPassword();
      await prepareObsHome(obsDir(), {
        collection: s.obsCollection,
        profile: s.obsProfile,
        outDir: resolveOutDir(),
        port,
        password,
      });
      log(`asking Windows for admin rights to copy OBS into ${elevatedObsDir()}`);
      const { USERDOMAIN, USERNAME } = process.env;
      const user = USERDOMAIN ? `${USERDOMAIN}\\${USERNAME}` : String(USERNAME);
      const script = enableScript({
        source: obsDir(),
        user,
        version: OBS_VERSION,
        resultFile,
        port,
        password,
        collection: s.obsCollection,
        profile: s.obsProfile,
        scene: s.obsScene,
      });
      await runElevated(script, resultFile);
      log('on: OBS now runs as admin');
    } else {
      log('asking Windows for admin rights to remove the admin OBS');
      await runElevated(disableScript(resultFile), resultFile);
      log('off');
    }
  } catch (err) {
    log(`failed: ${(err as Error).message}`);
    throw err;
  } finally {
    if (wasRunning) void startWatching();
  }
  return gameCaptureStatus();
}

async function quitApp(): Promise<void> {
  quitting = true;
  housekeeper.stop();
  matchUpdater.stop();
  await clipper.cancelAll().catch(() => undefined);
  await service.stop().catch(() => undefined);
  app.quit();
}

function libraryOptions(): LibraryOptions {
  return {
    recordingsDir: resolveOutDir(),
    maxAgeHours: settings?.maxAgeHours ?? 48,
    activeId: service.activeSessionId(),
    // Defined below; only called after boot.
    busyIds: clipper.busySessions(),
    championIcon: (key) => champions.iconPath(key),
  };
}

const champions = new ChampionAssets(join(localDataDir(), 'champions'));
const lcu = new LcuClient();
const matchUpdater = new MatchUpdater(
  libraryOptions,
  {
    gameLogsDir: async () => gameLogsDir(await leagueInstallDir()),
    matchHistory: () => lcu.matchHistory(),
    champions,
  },
  (ids) =>
    service.emitEvent({
      kind: 'library',
      message: `match details updated for ${ids.length === 1 ? 'a recording' : `${ids.length} recordings`}`,
      at: new Date().toISOString(),
      data: { ids, change: 'updated' } satisfies LibraryChange,
    }),
);

let ffmpegInstall: Promise<string> | null = null;
const ffmpegListeners = new Set<(p: DownloadProgress) => void>();

/** ffmpeg's path, downloading it the first time (once, however many clips are waiting). */
function ensureFfmpeg(onProgress: (p: DownloadProgress) => void): Promise<string> {
  if (!ffmpegInstall && isFfmpegInstalled(ffmpegDir())) return Promise.resolve(ffmpegExeIn(ffmpegDir()));
  ffmpegListeners.add(onProgress);
  ffmpegInstall ??= (async () => {
    service.emitEvent({ kind: 'log', message: `[clips] downloading ffmpeg ${FFMPEG_VERSION} (about 30 MB) to ${ffmpegDir()}`, at: new Date().toISOString() });
    try {
      return await installFfmpeg(ffmpegDir(), { onProgress: (p) => ffmpegListeners.forEach((l) => l(p)) });
    } finally {
      ffmpegInstall = null;
    }
  })();
  return ffmpegInstall.finally(() => ffmpegListeners.delete(onProgress));
}

/** Goes to the window only, like OBS setup progress. */
function sendClipProgress(data: ClipProgress): void {
  win?.webContents.send('recorder:event', {
    kind: 'clip',
    message: `clip ${data.id}: ${data.phase}`,
    at: new Date().toISOString(),
    data,
  } satisfies ServiceGuiEvent);
}

const clipper = new Clipper({
  clipsOptions: () => ({ clipsDir: resolveClipsDir() }),
  libraryOptions,
  ensureFfmpeg,
  emit: (e) => service.emitEvent(e),
  progress: sendClipProgress,
});

async function confirm(e: Electron.IpcMainInvokeEvent, options: Electron.MessageBoxOptions): Promise<boolean> {
  const parent = BrowserWindow.fromWebContents(e.sender);
  const choice = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
  return choice.response === 0;
}

function policyOf(s: Pick<GuiSettings, 'maxAgeHours' | 'maxStorageGb'>): StoragePolicy {
  return { maxAgeHours: s.maxAgeHours, maxStorageBytes: s.maxStorageGb * GB };
}

function notify(title: string, body: string): void {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body });
  n.on('click', () => void showWindow());
  n.show();
}

const housekeeper = new Housekeeper({
  options: libraryOptions,
  policy: () => policyOf(settings ?? { maxAgeHours: 48, maxStorageGb: 50 }),
  isRecording: () => service.activeSessionId() !== null,
  stopRecording: (reason) => service.stopRecording(reason),
  emit: (e) => service.emitEvent(e),
  notify,
  diskSpace: fakeDiskSpace(),
});

/**
 * Dev aid: pretend the recordings drive has this much free space.
 * LR_FAKE_FREE_GB=3, or a path to a file holding the number (re-read on every check).
 */
function fakeDiskSpace(): DiskSpaceReader | undefined {
  const raw = process.env.LR_FAKE_FREE_GB;
  if (!raw) return undefined;
  const read = async () => Number(Number.isFinite(Number(raw)) ? raw : (await readFile(raw, 'utf8')).trim());
  return async () => {
    const gbFree = await read().catch(() => NaN);
    return Number.isFinite(gbFree) ? { freeBytes: gbFree * GB, diskBytes: 500 * GB } : null;
  };
}

/**
 * Tightening the limits deletes recordings right away, so ask first. Returns
 * false if the user cancels. Recordings the old limits already condemned (the
 * next sweep would delete them anyway) don't count.
 */
async function confirmNewLimits(next: GuiSettings, parent: BrowserWindow | null): Promise<boolean> {
  if (!settings) return true;
  const sessions = await listSessions({ ...libraryOptions(), recordingsDir: resolveDir(next.outDir) });
  const now = new Date();
  const before = new Set(planCleanup(sessions, policyOf(settings), now).map((i) => i.id));
  const extra = planCleanup(sessions, policyOf(next), now).filter((i) => !before.has(i.id));
  if (extra.length === 0) return true;
  const bytes = extra.reduce((sum, i) => sum + i.bytes, 0);
  const options: Electron.MessageBoxOptions = {
    type: 'warning',
    buttons: ['Save and delete', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    title: 'New storage limits',
    message: `The new limits delete ${extra.length} recording${extra.length === 1 ? '' : 's'} (${gb(bytes)}) now.`,
    detail: 'Recordings you have kept are not affected. This cannot be undone.',
  };
  const choice = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
  return choice.response === 0;
}

const keptArg = z.boolean();

function setupIpc(): void {
  ipcMain.handle('settings:get', () => settings);
  ipcMain.handle('settings:save', async (e, next: unknown) => {
    if (!settings) throw new Error('settings not loaded yet');
    // Only dashboard-editable fields are accepted; obsExe & co. stay as they are.
    const merged = mergeRendererSettings(settings, next);
    merged.outDir = resolveDir(merged.outDir);
    merged.clipsDir = resolveDir(merged.clipsDir);
    if (!(await confirmNewLimits(merged, BrowserWindow.fromWebContents(e.sender)))) {
      throw new Error('Not saved: no recordings were deleted.');
    }
    settings = merged;
    await saveGuiSettings(settingsPath(), settings);
    await applyLoginItem();
    updateTray();
    void housekeeper.sweep('settings changed').catch(() => undefined);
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
  ipcMain.handle('library:list', () => listSessions(libraryOptions()));
  ipcMain.handle('library:get', (_e, id: unknown) => getSession(libraryOptions(), id));
  ipcMain.handle('library:setKept', async (_e, id: unknown, kept: unknown) => {
    const session = await setKept(libraryOptions(), id, keptArg.parse(kept));
    void housekeeper.check().catch(() => undefined);
    return session;
  });
  ipcMain.handle('library:delete', async (e, id: unknown) => {
    const opts = libraryOptions();
    sessionDir(opts.recordingsDir, id); // validate before asking
    if (opts.busyIds?.has(id as string)) throw new Error('A clip is being made from this recording: delete it once the clip is done.');
    const parent = BrowserWindow.fromWebContents(e.sender);
    const options: Electron.MessageBoxOptions = {
      type: 'warning',
      buttons: ['Delete', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      title: 'Delete recording',
      message: 'Delete this recording?',
      detail: 'The video and its markers are removed from disk. This cannot be undone.',
    };
    const choice = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
    if (choice.response !== 0) return false;
    await deleteSession(opts, id);
    void housekeeper.check().catch(() => undefined);
    return true;
  });
  ipcMain.handle('library:deleteMany', async (e, rawIds: unknown): Promise<DeleteSessionsResult | null> => {
    const opts = libraryOptions();
    const ids = [...new Set(parseArg(SessionIdsSchema, rawIds))];
    for (const id of ids) sessionDir(opts.recordingsDir, id); // validate before asking
    const parent = BrowserWindow.fromWebContents(e.sender);
    const options: Electron.MessageBoxOptions = {
      type: 'warning',
      buttons: ['Delete', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      title: 'Delete recordings',
      message: ids.length === 1 ? 'Delete this recording?' : `Delete ${ids.length} recordings?`,
      detail: 'The videos and their markers are removed from disk. This cannot be undone.',
    };
    const choice = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
    if (choice.response !== 0) return null;
    const result: DeleteSessionsResult = { deleted: [], failed: [] };
    for (const id of ids) {
      try {
        await deleteSession(libraryOptions(), id);
        result.deleted.push(id);
      } catch (err) {
        result.failed.push({ id, error: (err as Error).message });
      }
    }
    if (result.deleted.length) void housekeeper.check().catch(() => undefined);
    return result;
  });
  ipcMain.handle('library:reveal', async (_e, id: unknown) => {
    // Opens the folder itself (shell.openPath would also *run* a file), only ever a session folder.
    const dir = sessionDir(resolveOutDir(), id);
    const err = await shell.openPath(dir);
    if (err) throw new Error(err);
  });
  ipcMain.handle('library:rename', (_e, id: unknown, title: unknown) => setTitle(libraryOptions(), id, parseArg(TitleSchema, title)));
  ipcMain.handle('clips:list', () => listClips(clipper.options()));
  ipcMain.handle('clips:get', (_e, id: unknown) => getClip(clipper.options(), id));
  ipcMain.handle('clips:jobs', () => clipper.progress());
  ipcMain.handle('clips:create', (_e, req: unknown) => clipper.create(parseArg(CreateClipSchema, req)));
  ipcMain.handle('clips:rename', (_e, id: unknown, title: unknown) => renameClip(clipper.options(), id, parseArg(TitleSchema, title)));
  ipcMain.handle('clips:delete', async (e, id: unknown) => {
    const opts = clipper.options();
    clipDir(opts.clipsDir, id); // validate before asking
    if (clipper.activeIds().has(id as string)) {
      const ok = await confirm(e, {
        type: 'question',
        buttons: ['Stop making it', 'Keep going'],
        defaultId: 1,
        cancelId: 1,
        title: 'Cancel clip',
        message: 'This clip is still being made. Stop and discard it?',
      });
      return ok && clipper.cancel(id as string);
    }
    const ok = await confirm(e, {
      type: 'warning',
      buttons: ['Delete', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      title: 'Delete clip',
      message: 'Delete this clip?',
      detail: 'The clip video is removed from disk. This cannot be undone.',
    });
    if (!ok) return false;
    await deleteClip(opts, id);
    return true;
  });
  ipcMain.handle('clips:reveal', async (_e, id: unknown) => {
    const dir = clipDir(resolveClipsDir(), id);
    const video = join(dir, CLIP_VIDEO);
    // Select the video in Explorer (never open it: openPath would play it); a clip without one opens its folder.
    if (existsSync(video)) shell.showItemInFolder(video);
    else {
      const err = await shell.openPath(dir);
      if (err) throw new Error(err);
    }
  });
  ipcMain.handle('folder:openClips', async () => {
    const dir = resolveClipsDir();
    await mkdir(dir, { recursive: true });
    return shell.openPath(dir);
  });
  ipcMain.handle('capture:status', () => gameCaptureStatus());
  ipcMain.handle('capture:set', (_e, enabled: unknown) => setGameCapture(keptArg.parse(enabled)));
  ipcMain.handle('library:storage', () => housekeeper.latest() ?? housekeeper.check());
  ipcMain.handle('dialog:pickFolder', async (e, current: unknown, purpose: unknown) => {
    const parent = BrowserWindow.fromWebContents(e.sender);
    const clips = purpose === 'clips';
    const options: Electron.OpenDialogOptions = {
      title: clips ? 'Choose where to save clips' : 'Choose where to save recordings',
      defaultPath: typeof current === 'string' && isAbsolute(current) ? current : clips ? resolveClipsDir() : resolveOutDir(),
      properties: ['openDirectory', 'createDirectory'],
    };
    const r = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
    return r.canceled ? null : (r.filePaths[0] ?? null);
  });
  ipcMain.handle('setup:obs', () => obsSetupStatus());
  ipcMain.handle('setup:installObs', async () => {
    await ensureObs().catch(() => undefined); // the error is in lastSetup
    return obsSetupStatus();
  });
  ipcMain.handle('setup:finish', () => finishSetup());
  ipcMain.handle('app:version', () => app.getVersion());
  ipcMain.handle('folder:openRecordings', async () => {
    const dir = resolveOutDir();
    await mkdir(dir, { recursive: true });
    return shell.openPath(dir);
  });
}

async function trayIcon(): Promise<Electron.NativeImage> {
  const iconPath = resolveResource('tray.png') ?? resolveResource('icon.png');
  if (iconPath) return nativeImage.createFromPath(iconPath);
  // No icon of our own yet: use the one in electron.exe (an empty image is invisible).
  return app.getFileIcon(process.execPath, { size: 'small' }).catch(() => nativeImage.createEmpty());
}

async function setupTray(): Promise<void> {
  tray = new Tray(await trayIcon());
  tray.setToolTip(APP.displayName);
  tray.setContextMenu(buildMenu());
  tray.on('click', () => void showWindow());
  tray.on('double-click', () => void showWindow());
}

async function boot(): Promise<void> {
  await app.whenReady();
  if (process.platform === 'win32') app.setAppUserModelId(APP_USER_MODEL_ID);
  if (APP.dev) {
    console.log(
      `[gui] dev build: own settings (${userDataDir()}), OBS and logs (${localDataDir()}), ` +
        `no Start menu shortcut or launch at login. Set ${PROFILE_ENV}=installed to run as the installed app.`,
    );
  }
  const firstRun = !existsSync(settingsPath());
  settings = await loadGuiSettings(
    settingsPath(),
    defaultGuiSettings({
      outDir: join(app.getPath('videos'), APP.displayName),
      clipsDir: join(app.getPath('videos'), `${APP.displayName} Clips`),
    }),
  );
  if (!isAbsolute(settings.outDir)) settings.outDir = resolve(findAppRoot(), settings.outDir);
  if (!isAbsolute(settings.clipsDir)) settings.clipsDir = resolve(findAppRoot(), settings.clipsDir);
  // First run: the welcome wizard opens, and watching waits until it's finished.
  if (firstRun) settings.setupDone = false;
  if (firstRun) await saveGuiSettings(settingsPath(), settings).catch(() => undefined);
  await applyLoginItem();
  syncStartMenuShortcut(firstRun);
  handleMediaProtocol({ recordingsDir: resolveOutDir, clipsDir: resolveClipsDir, championIcon: (key) => champions.iconPath(key) });
  setupIpc();
  await setupTray();
  service.onEvent((e) => {
    win?.webContents.send('recorder:event', e);
    if (e.kind !== 'state' && e.kind !== 'storage') console.log(`[${e.kind}] ${e.message}`);
    if (e.kind === 'state' || e.kind === 'phase' || e.kind === 'game-start' || e.kind === 'game-end') updateTray();
    if (e.kind === 'library' && (e.data as LibraryChange | undefined)?.change === 'finalized') {
      void housekeeper.sweep('match saved').catch(() => undefined);
      for (const id of (e.data as LibraryChange).ids) matchUpdater.afterGame(id);
    }
    // The League client is running around a game: finish what earlier runs couldn't.
    if (e.kind === 'phase') void matchUpdater.run();
  });
  service.setStartGuard(() => housekeeper.canStart());
  housekeeper.start();
  void matchUpdater.run();

  // Open the window first: starting to watch can take a while (first run downloads OBS).
  // The welcome wizard shows even when started in the background, or it would never be seen.
  if (!isBackground() || wantsGui() || !settings.setupDone) await showWindow();

  if (!settings.setupDone) {
    // Download OBS while the wizard is open; it reports progress there.
    void ensureObs().catch(() => undefined);
    updateTray();
  } else if (settings.autoStartWatching) void startWatching();
  else updateTray();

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
