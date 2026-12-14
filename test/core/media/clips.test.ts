import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CLIP_THUMB,
  CLIP_VIDEO,
  ClipError,
  clipDir,
  clipMarkers,
  createClipFolder,
  deleteClip,
  getClip,
  listClips,
  renameClip,
  updateClip,
  type ClipsOptions,
  type NewClip,
} from '../../../src/core/media/clips.js';
import type { SessionMarker } from '../../../src/gui/protocol.js';

let root: string;
let opts: ClipsOptions;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'lr-clips-'));
  opts = { clipsDir: join(root, 'Clips') };
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const marker = (seq: number, videoTimeSec: number, type = 'ChampionKill'): SessionMarker => ({
  seq,
  gameTime: videoTimeSec,
  wallTime: '2026-12-10T12:00:00.000Z',
  type,
  summary: `${type} ${seq}`,
  videoTimeSec,
});

const init = (extra: Partial<NewClip> = {}): NewClip => ({
  title: 'Baron steal',
  startSec: 600,
  endSec: 630,
  source: { sessionId: '2026-12-10T11-00-00-000Z', startedAt: '2026-12-10T11:00:00.000Z', title: null },
  markers: [marker(1, 5, 'BaronKill')],
  ...extra,
});

async function readyClip(extra: Partial<NewClip> = {}, now = new Date('2026-12-10T12:00:00.000Z')) {
  const { id, dir } = await createClipFolder(opts, init(extra), now);
  await writeFile(join(dir, CLIP_VIDEO), 'video');
  await updateClip(opts, id, { status: 'ready' });
  return { id, dir };
}

describe('clipDir', () => {
  it.each([['..'], ['a/b'], ['a\\b'], ['.hidden'], [''], [42]])('rejects %j', (id) => {
    expect(() => clipDir(root, id)).toThrow(ClipError);
  });
});

describe('clipMarkers', () => {
  it('keeps the markers inside the clip, timed from its start', () => {
    const ms = [marker(1, 590), marker(2, 600), marker(3, 615.5), marker(4, 630), marker(5, 631)];
    expect(clipMarkers(ms, 600, 630).map((m) => [m.seq, m.videoTimeSec])).toEqual([
      [2, 0],
      [3, 15.5],
      [4, 30],
    ]);
  });
});

describe('clip library', () => {
  it('creates a folder per clip, named by its creation time, starting as processing', async () => {
    const now = new Date('2026-12-10T12:00:00.000Z');
    const a = await createClipFolder({ ...opts, activeIds: new Set() }, init(), now);
    const b = await createClipFolder(opts, init(), now);
    expect(a.id).toBe('2026-12-10T12-00-00-000Z');
    expect(b.id).toBe('2026-12-10T12-00-00-000Z-1');
    const meta = JSON.parse(await readFile(join(a.dir, 'meta.json'), 'utf8'));
    expect(meta).toMatchObject({ id: a.id, title: 'Baron steal', status: 'processing', startSec: 600, endSec: 630 });
  });

  it('lists ready clips newest first, with their video, size and thumbnail', async () => {
    const older = await readyClip({}, new Date('2026-12-09T12:00:00.000Z'));
    const newer = await readyClip({ title: 'Pentakill' }, new Date('2026-12-10T12:00:00.000Z'));
    await writeFile(join(newer.dir, CLIP_THUMB), 'jpg');
    await mkdir(join(opts.clipsDir, 'not-a-clip'));
    const list = await listClips(opts);
    expect(list.map((c) => c.id)).toEqual([newer.id, older.id]);
    expect(list[0]).toMatchObject({ title: 'Pentakill', status: 'ready', hasVideo: true, videoBytes: 5, durationSec: 30, markerCount: 1 });
    expect(list[0]!.thumbUrl).toMatch(new RegExp(`^lr-media://clip/${newer.id}/thumb\\?v=\\d+$`));
    expect(list[1]!.thumbUrl).toBeNull();
  });

  it('shows a clip being made as processing, and one left over from a crash as failed', async () => {
    const { id } = await createClipFolder(opts, init());
    expect((await listClips({ ...opts, activeIds: new Set([id]) }))[0]).toMatchObject({ status: 'processing', hasVideo: false });
    const [left] = await listClips(opts);
    expect(left).toMatchObject({ status: 'failed', hasVideo: false });
    expect(left!.error).toMatch(/Interrupted/);
  });

  it('reports a ready clip whose video went missing', async () => {
    const { id, dir } = await readyClip();
    await rm(join(dir, CLIP_VIDEO));
    expect(await getClip(opts, id)).toMatchObject({ status: 'failed', mediaUrl: null });
  });

  it('gives the markers and a media URL for a ready clip', async () => {
    const { id } = await readyClip({ markers: [marker(2, 20), marker(1, 5)] });
    const clip = await getClip(opts, id);
    expect(clip.mediaUrl).toBe(`lr-media://clip/${id}/video`);
    expect(clip.markers.map((m) => m.seq)).toEqual([1, 2]);
  });

  it('renames a clip, falling back to "Clip" when cleared', async () => {
    const { id } = await readyClip();
    expect((await renameClip(opts, id, '  Steal\nof the year ')).title).toBe('Steal of the year');
    expect((await renameClip(opts, id, '   ')).title).toBe('Clip');
    expect((await getClip(opts, id)).title).toBe('Clip');
  });

  it('records why a clip failed, and forgets it once it succeeds', async () => {
    const { id, dir } = await createClipFolder(opts, init());
    await updateClip(opts, id, { status: 'failed', error: 'disk full' });
    expect((await getClip(opts, id)).error).toBe('disk full');
    await writeFile(join(dir, CLIP_VIDEO), 'video');
    expect(await updateClip(opts, id, { status: 'ready' })).toMatchObject({ status: 'ready', error: null });
  });

  it('deletes a clip, but not one still being made', async () => {
    const { id, dir } = await readyClip();
    await expect(deleteClip({ ...opts, activeIds: new Set([id]) }, id)).rejects.toThrow(/still being made/);
    await deleteClip(opts, id);
    expect(existsSync(dir)).toBe(false);
    await expect(deleteClip(opts, id)).rejects.toThrow(/not found/);
  });
});
