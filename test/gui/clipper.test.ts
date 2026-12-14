import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLIP_THUMB, CLIP_VIDEO, getClip, listClips } from '../../src/core/media/clips.js';
import { FfmpegError, type FfmpegRun, type FfmpegRunner } from '../../src/core/media/ffmpeg.js';
import { deleteSession } from '../../src/core/media/library.js';
import { Clipper, type ClipperDeps } from '../../src/gui/clipper.js';
import type { ClipProgress } from '../../src/gui/protocol.js';

const SESSION = '2026-12-10T11-00-00-000Z';
let root: string;
let recordingsDir: string;
let clipsDir: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'lr-clipper-'));
  recordingsDir = join(root, 'recordings');
  clipsDir = join(root, 'clips');
  const dir = join(recordingsDir, SESSION);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'meta.json'),
    JSON.stringify({ id: SESSION, startedAt: '2026-12-10T11:00:00.000Z', endedAt: '2026-12-10T11:40:00.000Z', title: 'Ranked win' }),
  );
  await writeFile(join(dir, 'video.mkv'), 'source video');
  const markers = [
    { seq: 1, gameTime: 0, wallTime: '', type: 'ChampionKill', summary: 'early', videoTimeSec: 100 },
    { seq: 2, gameTime: 0, wallTime: '', type: 'BaronKill', summary: 'baron', videoTimeSec: 610 },
  ];
  await writeFile(join(dir, 'markers.jsonl'), markers.map((m) => JSON.stringify(m)).join('\n') + '\n');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

interface Call {
  args: string[];
  finish: (err?: Error) => void;
  onTime?: (t: number) => void;
  killed: boolean;
}

/** A fake ffmpeg: writes its output file when finished, and finishes when the test says. */
function fakeFfmpeg(auto = true) {
  const calls: Call[] = [];
  const run: FfmpegRunner = (_exe, args, onTime) => {
    let resolve!: () => void;
    let reject!: (e: Error) => void;
    const done = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const call: Call = {
      args,
      onTime,
      killed: false,
      finish: (err) => {
        if (err) return reject(err);
        void writeFile(args.at(-1)!, 'output').then(resolve, reject);
      },
    };
    calls.push(call);
    if (auto) call.finish();
    const handle: FfmpegRun = {
      done,
      kill: () => {
        call.killed = true;
        reject(new FfmpegError('cancelled'));
      },
    };
    return handle;
  };
  return { run, calls };
}

function makeClipper(run: FfmpegRunner, overrides: Partial<ClipperDeps> = {}) {
  const progress: ClipProgress[] = [];
  const emit = vi.fn();
  const clipper = new Clipper({
    clipsOptions: () => ({ clipsDir }),
    libraryOptions: () => ({ recordingsDir, maxAgeHours: 48 }),
    ensureFfmpeg: async () => 'C:/ffmpeg/ffmpeg.exe',
    emit,
    progress: (p) => progress.push(p),
    run,
    ...overrides,
  });
  return { clipper, progress, emit };
}

const until = async (cond: () => boolean) => {
  for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(cond()).toBe(true);
};

describe('Clipper', () => {
  it('cuts the clip and its thumbnail in the background, then marks it ready', async () => {
    const ff = fakeFfmpeg();
    const { clipper, progress } = makeClipper(ff.run);
    const queued = await clipper.create({ sessionId: SESSION, startSec: 600, endSec: 630, title: 'Baron' });
    expect(queued).toMatchObject({ status: 'processing', title: 'Baron', source: { sessionId: SESSION, title: 'Ranked win' } });
    await clipper.idle();

    const clip = await getClip(clipper.options(), queued.id);
    expect(clip).toMatchObject({ status: 'ready', hasVideo: true, startSec: 600, endSec: 630 });
    expect(clip.markers.map((m) => [m.summary, m.videoTimeSec])).toEqual([['baron', 10]]);
    const dir = join(clipsDir, queued.id);
    expect(existsSync(join(dir, CLIP_VIDEO))).toBe(true);
    expect(existsSync(join(dir, CLIP_THUMB))).toBe(true);
    expect(existsSync(join(dir, `${CLIP_VIDEO}.partial`))).toBe(false);

    // The cut reads the recording and writes a partial file first; the thumbnail reads the finished clip.
    expect(ff.calls[0]!.args).toContain(join(recordingsDir, SESSION, 'video.mkv'));
    expect(ff.calls[0]!.args.at(-1)).toBe(join(dir, `${CLIP_VIDEO}.partial`));
    expect(ff.calls[1]!.args).toContain(join(dir, CLIP_VIDEO));
    expect(progress.map((p) => p.phase)).toEqual(['queued', 'cutting', 'thumbnail', 'done']);
    expect(clipper.activeIds().size).toBe(0);
  });

  it('keeps the recording from being deleted while its clip is made', async () => {
    const ff = fakeFfmpeg(false);
    const { clipper } = makeClipper(ff.run);
    await clipper.create({ sessionId: SESSION, startSec: 600, endSec: 630, title: 'x' });
    expect(clipper.busySessions()).toEqual(new Set([SESSION]));
    await expect(deleteSession({ recordingsDir, maxAgeHours: 48, busyIds: clipper.busySessions() }, SESSION)).rejects.toThrow(
      /clip is being made/,
    );
    await until(() => ff.calls.length === 1);
    ff.calls[0]!.finish();
    await until(() => ff.calls.length === 2);
    ff.calls[1]!.finish();
    await clipper.idle();
    expect(clipper.busySessions().size).toBe(0);
  });

  it('reports cutting progress as a fraction of the clip', async () => {
    const ff = fakeFfmpeg(false);
    const { clipper, progress } = makeClipper(ff.run);
    await clipper.create({ sessionId: SESSION, startSec: 600, endSec: 640, title: 'x' });
    await until(() => ff.calls.length === 1);
    ff.calls[0]!.onTime!(10);
    expect(progress.at(-1)).toMatchObject({ phase: 'cutting', fraction: 0.25 });
    ff.calls[0]!.finish();
    await until(() => ff.calls.length === 2);
    ff.calls[1]!.finish();
    await clipper.idle();
  });

  it('runs clips one at a time', async () => {
    const ff = fakeFfmpeg(false);
    const { clipper } = makeClipper(ff.run);
    await clipper.create({ sessionId: SESSION, startSec: 0, endSec: 10, title: 'a' });
    await clipper.create({ sessionId: SESSION, startSec: 10, endSec: 20, title: 'b' });
    await until(() => ff.calls.length === 1);
    await new Promise((r) => setTimeout(r, 20));
    expect(ff.calls).toHaveLength(1);
    ff.calls[0]!.finish();
    await until(() => ff.calls.length === 2);
    ff.calls[1]!.finish();
    await until(() => ff.calls.length === 3);
    ff.calls[2]!.finish();
    await until(() => ff.calls.length === 4);
    ff.calls[3]!.finish();
    await clipper.idle();
    expect((await listClips(clipper.options())).map((c) => c.status)).toEqual(['ready', 'ready']);
  });

  it('cancels a clip being cut and removes its folder', async () => {
    const ff = fakeFfmpeg(false);
    const { clipper, progress } = makeClipper(ff.run);
    const { id } = await clipper.create({ sessionId: SESSION, startSec: 600, endSec: 630, title: 'x' });
    await until(() => ff.calls.length === 1);
    expect(clipper.cancel(id)).toBe(true);
    await clipper.idle();
    expect(ff.calls[0]!.killed).toBe(true);
    expect(existsSync(join(clipsDir, id))).toBe(false);
    expect(progress.at(-1)).toMatchObject({ id, phase: 'cancelled' });
    expect(clipper.cancel(id)).toBe(false);
  });

  it('keeps a failed clip with the reason, and no half-written video', async () => {
    const ff = fakeFfmpeg(false);
    const { clipper, progress, emit } = makeClipper(ff.run);
    const { id } = await clipper.create({ sessionId: SESSION, startSec: 600, endSec: 630, title: 'x' });
    await until(() => ff.calls.length === 1);
    ff.calls[0]!.finish(new FfmpegError('No space left on device'));
    await clipper.idle();
    const clip = await getClip(clipper.options(), id);
    expect(clip).toMatchObject({ status: 'failed', error: 'No space left on device', hasVideo: false });
    expect(existsSync(join(clipsDir, id, `${CLIP_VIDEO}.partial`))).toBe(false);
    expect(progress.at(-1)).toMatchObject({ phase: 'failed', error: 'No space left on device' });
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'error' }));
  });

  it('still saves the clip when the thumbnail fails', async () => {
    const ff = fakeFfmpeg(false);
    const { clipper } = makeClipper(ff.run);
    const { id } = await clipper.create({ sessionId: SESSION, startSec: 600, endSec: 630, title: 'x' });
    await until(() => ff.calls.length === 1);
    ff.calls[0]!.finish();
    await until(() => ff.calls.length === 2);
    ff.calls[1]!.finish(new FfmpegError('bad frame'));
    await clipper.idle();
    expect(await getClip(clipper.options(), id)).toMatchObject({ status: 'ready', thumbUrl: null });
  });

  it('reports the ffmpeg download as the first phase, and a failed download as a failed clip', async () => {
    const ff = fakeFfmpeg();
    const { clipper, progress } = makeClipper(ff.run, {
      ensureFfmpeg: async (onProgress) => {
        onProgress({ receivedBytes: 10, totalBytes: 40 });
        throw new Error('ffmpeg download failed: HTTP 503');
      },
    });
    const { id } = await clipper.create({ sessionId: SESSION, startSec: 600, endSec: 630, title: 'x' });
    await clipper.idle();
    expect(progress.map((p) => p.phase)).toEqual(['queued', 'download', 'failed']);
    expect(progress[1]).toMatchObject({ fraction: 0.25 });
    expect((await getClip(clipper.options(), id)).error).toMatch(/HTTP 503/);
  });

  it('refuses clips it cannot make', async () => {
    const { clipper } = makeClipper(fakeFfmpeg().run);
    await expect(clipper.create({ sessionId: '../x', startSec: 0, endSec: 10, title: '' })).rejects.toThrow(/Invalid session id/);
    await expect(clipper.create({ sessionId: SESSION, startSec: 10, endSec: 10.5, title: '' })).rejects.toThrow(/at least 1 second/);
    await expect(clipper.create({ sessionId: SESSION, startSec: 9000, endSec: 9010, title: '' })).rejects.toThrow(/after the end/);
    await rm(join(recordingsDir, SESSION, 'video.mkv'));
    await expect(clipper.create({ sessionId: SESSION, startSec: 0, endSec: 10, title: '' })).rejects.toThrow(/no video/);
    expect(existsSync(clipsDir) ? JSON.stringify(await listClips(clipper.options())) : '[]').toBe('[]');
  });

  it('refuses to clip a match that is still recording', async () => {
    const { clipper } = makeClipper(fakeFfmpeg().run, {
      libraryOptions: () => ({ recordingsDir, maxAgeHours: 48, activeId: SESSION }),
    });
    const meta = JSON.parse(await readFile(join(recordingsDir, SESSION, 'meta.json'), 'utf8'));
    delete meta.endedAt;
    await writeFile(join(recordingsDir, SESSION, 'meta.json'), JSON.stringify(meta));
    await expect(clipper.create({ sessionId: SESSION, startSec: 0, endSec: 10, title: '' })).rejects.toThrow(/still being recorded/);
  });
});
