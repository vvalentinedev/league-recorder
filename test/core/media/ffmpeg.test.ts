import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DownloadError } from '../../../src/download.js';
import {
  FFMPEG_ASSET,
  clipArgs,
  ffmpegExeIn,
  installFfmpeg,
  progressReader,
  thumbnailArgs,
} from '../../../src/core/media/ffmpeg.js';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'lr-ffmpeg-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

describe('clipArgs', () => {
  const args = clipArgs({ input: 'C:/rec/video.mkv', output: 'C:/clips/a/clip.mp4.partial', startSec: 600.25, endSec: 630.5 });

  it('seeks before the input so the cut starts on the keyframe at or before the start', () => {
    expect(args.indexOf('-ss')).toBeLessThan(args.indexOf('-i'));
    expect(after(args, '-ss')).toBe('600.250');
    expect(after(args, '-i')).toBe('C:/rec/video.mkv');
  });

  it('ends at the chosen end, and copies without re-encoding into an MP4', () => {
    expect(args.indexOf('-t')).toBeGreaterThan(args.indexOf('-i'));
    expect(after(args, '-t')).toBe('30.250');
    expect(after(args, '-c')).toBe('copy');
    expect(after(args, '-avoid_negative_ts')).toBe('make_zero');
    expect(after(args, '-movflags')).toBe('+faststart');
    expect(after(args, '-f')).toBe('mp4');
    expect(args.at(-1)).toBe('C:/clips/a/clip.mp4.partial');
  });

  it('keeps the video and any audio, reports progress, and never waits for input', () => {
    expect(args.filter((a, i) => args[i - 1] === '-map')).toEqual(['0:v:0', '0:a?']);
    expect(after(args, '-progress')).toBe('pipe:1');
    expect(args).toContain('-nostdin');
    expect(args).toContain('-y');
  });
});

describe('thumbnailArgs', () => {
  it('grabs one scaled frame', () => {
    const args = thumbnailArgs({ input: 'clip.mp4', output: 'thumb.jpg', atSec: 15 });
    expect(after(args, '-ss')).toBe('15.000');
    expect(after(args, '-frames:v')).toBe('1');
    expect(after(args, '-vf')).toBe('scale=480:-2');
    expect(args.at(-1)).toBe('thumb.jpg');
  });
});

describe('progressReader', () => {
  it('reads out_time_us from chunks split anywhere', () => {
    const times: number[] = [];
    const feed = progressReader((t) => times.push(t));
    feed('frame=10\nout_time_us=1500');
    feed('000\nout_time=00:00:01.500000\nprogress=continue\r\nout_time_us=N/A\nout_time_ms=2000000\n');
    expect(times).toEqual([1.5, 2]);
  });
});

describe('installFfmpeg', () => {
  const exeBytes = Buffer.from('MZ not really ffmpeg');
  const gz = gzipSync(exeBytes);
  const asset = { url: 'https://example.test/ffmpeg.gz', size: gz.length, sha256: createHash('sha256').update(gz).digest('hex') };

  it('pins a GitHub release asset by size and digest', () => {
    expect(FFMPEG_ASSET.url).toMatch(/^https:\/\/github\.com\/eugeneware\/ffmpeg-static\/releases\/download\/b[\d.]+\/ffmpeg-win32-x64\.gz$/);
    expect(FFMPEG_ASSET.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(FFMPEG_ASSET.size).toBeGreaterThan(1_000_000);
  });

  it('downloads, checks and unpacks ffmpeg, then leaves nothing else behind', async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(new Response(gz)));
    const dir = join(root, 'ffmpeg');
    const exe = await installFfmpeg(dir, { asset, fetchImpl });
    expect(exe).toBe(ffmpegExeIn(dir));
    expect(await readFile(exe)).toEqual(exeBytes);
    expect(await readdir(dir)).toEqual([exe.split(/[\\/]/).pop()]);
    // Installed: no second download.
    await installFfmpeg(dir, { asset, fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('refuses a download that is not the pinned file', async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(new Response(gz)));
    const dir = join(root, 'ffmpeg');
    await expect(installFfmpeg(dir, { asset: { ...asset, sha256: '0'.repeat(64) }, fetchImpl })).rejects.toThrow(DownloadError);
    expect(existsSync(ffmpegExeIn(dir))).toBe(false);
    expect(await readdir(dir)).toEqual([]);
  });

  it('reports an HTTP failure', async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(new Response('gone', { status: 404 })));
    await expect(installFfmpeg(join(root, 'ffmpeg'), { asset, fetchImpl })).rejects.toThrow(/ffmpeg download failed: HTTP 404/);
  });
});
