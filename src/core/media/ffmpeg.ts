// ffmpeg cuts clips and grabs their thumbnails. It isn't shipped with the app:
// the first clip downloads a pinned build (one gzipped ffmpeg.exe, about 30 MB)
// into the app's data folder and checks its SHA-256, like OBS.
// No electron imports: the same code backs the GUI and the tests.
import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { downloadVerified, type DownloadProgress, type PinnedAsset } from '../../download.js';

export const FFMPEG_VERSION = '6.1.1';

/**
 * eugeneware/ffmpeg-static's static Windows build (GPL). x64 only: Windows on
 * ARM runs it emulated. Digest as published by GitHub for the release asset.
 */
export const FFMPEG_ASSET: PinnedAsset = {
  url: `https://github.com/eugeneware/ffmpeg-static/releases/download/b${FFMPEG_VERSION}/ffmpeg-win32-x64.gz`,
  size: 29_581_307,
  sha256: '8883a3dffbd0a16cf4ef95206ea05283f78908dbfb118f73c83f4951dcc06d77',
};

export function ffmpegExeIn(dir: string): string {
  return join(dir, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
}

export function isFfmpegInstalled(dir: string): boolean {
  return existsSync(ffmpegExeIn(dir));
}

export interface FfmpegInstallOptions {
  onProgress?: (p: DownloadProgress) => void;
  /** Overrides for tests. */
  asset?: PinnedAsset;
  fetchImpl?: typeof fetch;
}

/** Download ffmpeg into `dir` unless it's there. The exe only appears once complete and verified. */
export async function installFfmpeg(dir: string, opts: FfmpegInstallOptions = {}): Promise<string> {
  const exe = ffmpegExeIn(dir);
  if (existsSync(exe)) return exe;
  await mkdir(dir, { recursive: true });
  const gz = join(dir, 'ffmpeg.gz.download');
  const partial = `${exe}.partial`;
  try {
    await downloadVerified(opts.asset ?? FFMPEG_ASSET, gz, { what: 'ffmpeg', onProgress: opts.onProgress, fetchImpl: opts.fetchImpl });
    await pipeline(createReadStream(gz), createGunzip(), createWriteStream(partial));
    await rename(partial, exe);
  } finally {
    await rm(gz, { force: true });
    await rm(partial, { force: true });
  }
  return exe;
}

/** Seconds as ffmpeg reads them, to the millisecond. */
const secs = (n: number) => Math.max(0, n).toFixed(3);

const QUIET = ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error'];

/**
 * Cut [startSec, endSec] out of a recording into an MP4, without re-encoding.
 *
 * Stream copy can only start on a keyframe. With -ss before -i, ffmpeg seeks
 * to the keyframe at or before startSec and keeps the frames from there, so a
 * clip comes out a little longer than asked, never shorter; -t still ends it at
 * endSec. avoid_negative_ts shifts those lead-in frames to start at 0, so they
 * play rather than being hidden by an edit list.
 */
export function clipArgs(o: { input: string; output: string; startSec: number; endSec: number }): string[] {
  return [
    ...QUIET,
    '-nostats',
    '-progress',
    'pipe:1',
    '-ss',
    secs(o.startSec),
    '-i',
    o.input,
    '-t',
    secs(o.endSec - o.startSec),
    '-map',
    '0:v:0',
    '-map',
    '0:a?',
    '-c',
    'copy',
    '-map_chapters',
    '-1',
    '-avoid_negative_ts',
    'make_zero',
    // The index goes at the front, so the clip starts playing before it's fully loaded (and in chat apps).
    '-movflags',
    '+faststart',
    '-f',
    'mp4',
    o.output,
  ];
}

/** One frame at `atSec`, 480 px wide, as a JPEG. */
export function thumbnailArgs(o: { input: string; output: string; atSec: number }): string[] {
  return [
    ...QUIET,
    '-ss',
    secs(o.atSec),
    '-i',
    o.input,
    '-frames:v',
    '1',
    '-vf',
    'scale=480:-2',
    '-q:v',
    '4',
    '-f',
    'image2',
    '-update',
    '1',
    o.output,
  ];
}

/**
 * Reads `-progress pipe:1` output: blocks of key=value lines. Calls back with
 * the output time reached, in seconds. Feed it raw chunks; lines may be split.
 */
export function progressReader(onTime: (sec: number) => void): (chunk: string) => void {
  let rest = '';
  return (chunk) => {
    const lines = (rest + chunk).split(/\r?\n/);
    rest = lines.pop() ?? '';
    for (const line of lines) {
      const m = /^out_time_(?:us|ms)=(\d+)$/.exec(line.trim());
      if (m) onTime(Number(m[1]) / 1e6);
    }
  };
}

export class FfmpegError extends Error {}

export interface FfmpegRun {
  /** Resolves when ffmpeg exits with 0; rejects with FfmpegError otherwise (or once killed). */
  done: Promise<void>;
  kill(): void;
}

/** Spawns ffmpeg; `onTime` gets progress for commands with -progress pipe:1. */
export type FfmpegRunner = (exe: string, args: string[], onTime?: (sec: number) => void) => FfmpegRun;

export const runFfmpeg: FfmpegRunner = (exe, args, onTime) => {
  const child = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let killed = false;
  let stderr = '';
  const read = onTime ? progressReader(onTime) : null;
  child.stdout.setEncoding('utf8').on('data', (c: string) => read?.(c));
  child.stderr.setEncoding('utf8').on('data', (c: string) => {
    stderr = (stderr + c).slice(-4000);
  });
  const done = new Promise<void>((resolve, reject) => {
    child.on('error', (err) => reject(new FfmpegError(`ffmpeg could not start: ${err.message}`)));
    child.on('close', (code) => {
      if (killed) reject(new FfmpegError('cancelled'));
      else if (code === 0) resolve();
      else reject(new FfmpegError(lastLines(stderr) || `ffmpeg exited with code ${code}`));
    });
  });
  return {
    done,
    kill: () => {
      killed = true;
      child.kill();
    },
  };
};

function lastLines(text: string): string {
  return text.trim().split(/\r?\n/).slice(-3).join(' ').trim();
}
