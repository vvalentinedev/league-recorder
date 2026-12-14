// Installs the managed portable OBS into the app's data folder on first use:
// copies a dev checkout's vendor/obs-portable if there is one, otherwise
// downloads the pinned release zip and checks its SHA-256 before using it.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, readdir, rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { obsExeIn } from '../app-paths.js';
import { DownloadError, downloadVerified, type PinnedAsset } from '../download.js';

// 31.1+ ships the dual-signed game-capture hook that works with Vanguard.
export const OBS_VERSION = '31.1.2';

export type ObsAsset = PinnedAsset;

// Digests as published by GitHub for the release assets.
const RELEASE = `https://github.com/obsproject/obs-studio/releases/download/${OBS_VERSION}`;
export const OBS_ASSETS: Record<string, ObsAsset> = {
  x64: {
    url: `${RELEASE}/OBS-Studio-${OBS_VERSION}-Windows-x64.zip`,
    size: 183_785_050,
    sha256: '9513cd402936593a6a5500da5d2bd49e6cd04dce05509c7b7f48dd25c391d2d8',
  },
  arm64: {
    url: `${RELEASE}/OBS-Studio-${OBS_VERSION}-Windows-arm64.zip`,
    size: 162_960_164,
    sha256: '1e6740c7ddb7b9ee0049d402b9922df95ff2fdb4d0415eafb6e57556d8af648d',
  },
};

export interface InstallProgress {
  phase: 'copy' | 'download' | 'extract' | 'done';
  receivedBytes?: number;
  totalBytes?: number;
}

export interface InstallOptions {
  /** A dev checkout's vendor/obs-portable: copied instead of downloading. */
  localCopy?: string;
  onProgress?: (p: InstallProgress) => void;
  /** Overrides for tests. */
  asset?: ObsAsset;
  fetchImpl?: typeof fetch;
}

export function isObsInstalled(dir: string): boolean {
  return existsSync(obsExeIn(dir));
}

export class ObsInstallError extends Error {}

async function download(asset: ObsAsset, file: string, opts: InstallOptions): Promise<void> {
  try {
    await downloadVerified(asset, file, {
      what: 'OBS',
      fetchImpl: opts.fetchImpl,
      onProgress: (p) => opts.onProgress?.({ phase: 'download', ...p }),
    });
  } catch (err) {
    throw err instanceof DownloadError ? new ObsInstallError(err.message) : err;
  }
}

async function extractZip(zip: string, dest: string): Promise<void> {
  // bsdtar ships with Windows 10 1803+ and reads zip files; use it by full path
  // so a tar.exe from Git or MSYS on PATH can't stand in for it.
  const tar = process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  await promisify(execFile)(tar, ['-xf', zip, '-C', dest], { windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
}

/** The zip may hold the OBS files directly or inside one top-level folder. */
async function findObsRoot(dir: string): Promise<string | null> {
  if (existsSync(obsExeIn(dir))) return dir;
  const entries = await readdir(dir, { withFileTypes: true });
  const sub = entries.filter((e) => e.isDirectory());
  if (sub.length === 1 && existsSync(obsExeIn(join(dir, sub[0]!.name)))) return join(dir, sub[0]!.name);
  return null;
}

/** Install OBS into `dir` unless it's already there. The folder only appears once complete. */
export async function installObs(dir: string, opts: InstallOptions = {}): Promise<void> {
  if (isObsInstalled(dir)) return;
  const partial = `${dir}.partial`;
  await rm(partial, { recursive: true, force: true });
  await mkdir(partial, { recursive: true });
  try {
    if (opts.localCopy && isObsInstalled(opts.localCopy)) {
      opts.onProgress?.({ phase: 'copy' });
      // Leave the dev copy's own config and logs behind; they are seeded on every launch.
      const skip = new Set(['config', 'obs-managed.log', 'managed.pid']);
      await cp(opts.localCopy, partial, {
        recursive: true,
        filter: (src) => src === opts.localCopy || !skip.has(basename(src)) || dirname(src) !== opts.localCopy,
      });
    } else {
      const asset = opts.asset ?? OBS_ASSETS[process.arch];
      if (!asset) throw new ObsInstallError(`No portable OBS build for this CPU (${process.arch}).`);
      const zip = `${dir}.zip.download`;
      try {
        await download(asset, zip, opts);
        opts.onProgress?.({ phase: 'extract' });
        await extractZip(zip, partial);
      } finally {
        await rm(zip, { force: true });
      }
    }
    const root = await findObsRoot(partial);
    if (!root) throw new ObsInstallError('The OBS package did not contain bin/64bit/obs64.exe.');
    await rm(dir, { recursive: true, force: true });
    await mkdir(dirname(dir), { recursive: true });
    await rename(root, dir);
    opts.onProgress?.({ phase: 'done' });
  } finally {
    await rm(partial, { recursive: true, force: true });
  }
}
