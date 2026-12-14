// Where the installed app keeps its files. Nothing is written next to the
// app's own code (an npm update replaces that folder). No electron imports:
// the `league-recorder --doctor` command uses this too.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Overrides which profile runs: `dev` or `installed`. Unset, a source checkout
 * runs as dev and everything else (Setup.exe, npm install) as installed.
 */
export const PROFILE_ENV = 'LEAGUE_RECORDER_PROFILE';

/**
 * Whether this run is a contributor's dev build. A dev build keeps its own
 * settings, OBS, logs, scheduled task and recordings, and leaves the Start
 * menu shortcut and launch at login alone, so it can run next to an installed
 * copy without changing it. A source checkout is recognised by tsconfig.json,
 * which neither Setup.exe's build nor the npm package contains.
 */
export function detectDevProfile(env: NodeJS.ProcessEnv, root: string | null): boolean {
  const forced = env[PROFILE_ENV]?.trim().toLowerCase();
  if (forced === 'dev') return true;
  if (forced === 'installed') return false;
  if (forced) console.warn(`[app] ${PROFILE_ENV}=${forced} is not dev or installed: ignored`);
  return root !== null && existsSync(join(root, 'tsconfig.json'));
}

function packageRootOrNull(): string | null {
  try {
    return packageRoot();
  } catch {
    return null;
  }
}

/** Everything else that names the app comes from the names below. */
export interface AppIdentity {
  dev: boolean;
  /** Folder name under %APPDATA% and %LOCALAPPDATA%; also Windows' AppUserModelID. */
  id: string;
  /** Window and tray title, recordings folder under Videos. */
  displayName: string;
  /** The scheduled task that runs OBS as admin, and its folder in Program Files. */
  elevatedName: string;
}

export function appIdentity(dev: boolean): AppIdentity {
  return dev
    ? { dev, id: 'league-recorder-dev', displayName: 'League Recorder (dev)', elevatedName: 'League Recorder OBS (dev)' }
    : { dev, id: 'league-recorder', displayName: 'League Recorder', elevatedName: 'League Recorder OBS' };
}

/** This process's identity, decided once at startup. */
export const APP: AppIdentity = appIdentity(detectDevProfile(process.env, packageRootOrNull()));

/**
 * The package folder (holds package.json, assets/, and in a checkout vendor/),
 * the same whether this runs from src/ (tsx) or dist/src/ (built).
 */
export function packageRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(dir, 'package.json'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error(`league-recorder: no package.json above ${fileURLToPath(import.meta.url)}`);
}

/**
 * assets/ (OBS scenes and profile). In Setup.exe's build the package is an
 * app.asar archive and assets/ is unpacked next to it, so OBS's files can be
 * copied with plain fs calls.
 */
export function assetsDir(): string {
  const root = packageRoot();
  const unpacked = join(`${root}.unpacked`, 'assets');
  return basename(root) === 'app.asar' && existsSync(unpacked) ? unpacked : join(root, 'assets');
}

/** Machine-local data: OBS binaries and logs (large; must not roam). */
export function localDataDir(): string {
  const base = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
  return join(base, APP.id);
}

/** Electron's userData folder (settings.json); main.ts sets it, which also scopes the single-instance lock. */
export function userDataDir(): string {
  const base = process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming');
  return join(base, APP.id);
}

export function obsDir(): string {
  return join(localDataDir(), 'obs');
}

/** ffmpeg, downloaded the first time a clip is made. */
export function ffmpegDir(): string {
  return join(localDataDir(), 'ffmpeg');
}

export function logsDir(): string {
  return join(localDataDir(), 'logs');
}

/** The managed OBS executable inside an OBS folder. */
export function obsExeIn(dir: string): string {
  return join(dir, 'bin', '64bit', 'obs64.exe');
}
