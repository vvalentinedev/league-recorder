// Where the installed app keeps its files. Nothing is written next to the
// app's own code (an npm update replaces that folder). No electron imports:
// the `league-recorder --doctor` command uses this too.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const APP_NAME = 'league-recorder';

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
  return join(base, APP_NAME);
}

/** Electron's userData folder (settings.json), as app.getPath('userData') resolves it. */
export function userDataDir(): string {
  const base = process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming');
  return join(base, APP_NAME);
}

export function obsDir(): string {
  return join(localDataDir(), 'obs');
}

export function logsDir(): string {
  return join(localDataDir(), 'logs');
}

/** The managed OBS executable inside an OBS folder. */
export function obsExeIn(dir: string): string {
  return join(dir, 'bin', '64bit', 'obs64.exe');
}
