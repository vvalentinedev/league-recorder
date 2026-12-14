import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  LibraryError,
  deleteSession,
  getSession,
  listSessions,
  markerVideoTime,
  sessionDir,
  setKept,
  setTitle,
  type LibraryOptions,
} from '../../../src/core/media/library.js';
import { finalizeSession } from '../../../src/store.js';

let root: string;
let opts: LibraryOptions;

async function makeSession(id: string, meta: Record<string, unknown> | null, files: Record<string, string> = {}) {
  const dir = join(root, id);
  await mkdir(dir, { recursive: true });
  if (meta) await writeFile(join(dir, 'meta.json'), JSON.stringify(meta));
  for (const [name, body] of Object.entries(files)) await writeFile(join(dir, name), body);
  return dir;
}

const marker = (seq: number, wallTime: string, extra: Record<string, unknown> = {}) => ({
  seq,
  gameTime: seq * 60,
  wallTime,
  type: 'ChampionKill',
  summary: `kill ${seq}`,
  ...extra,
});

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'lr-lib-'));
  opts = { recordingsDir: root, maxAgeHours: 7 * 24 };
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('sessionDir', () => {
  it('accepts a session id', () => {
    expect(sessionDir(root, '2026-12-08T04-19-46-631Z')).toBe(join(root, '2026-12-08T04-19-46-631Z'));
  });

  it.each([
    ['traversal', '..'],
    ['nested traversal', 'a/../../x'],
    ['a path separator', 'a/b'],
    ['a backslash', 'a\\b'],
    ['an absolute path', 'C:\\Windows'],
    ['a leading dot', '.hidden'],
    ['an empty string', ''],
    ['a non-string', 42],
  ])('rejects %s', (_label, id) => {
    expect(() => sessionDir(root, id)).toThrow(LibraryError);
  });
});

describe('listSessions', () => {
  it('lists sessions newest first with duration, video and expiry', async () => {
    await makeSession(
      'old',
      { startedAt: '2026-12-01T10:00:00.000Z', endedAt: '2026-12-01T10:30:00.000Z', markerCount: 3 },
      { 'video.mkv': 'xxxx' },
    );
    await makeSession('new', { startedAt: '2026-12-08T10:00:00.000Z', endedAt: '2026-12-08T10:20:00.000Z', kept: true });

    const list = await listSessions(opts);
    expect(list.map((s) => s.id)).toEqual(['new', 'old']);

    const old = list[1]!;
    expect(old).toMatchObject({ durationSec: 1800, markerCount: 3, hasVideo: true, videoBytes: 4, status: 'ready', kept: false });
    expect(old.expiresAt).toBe('2026-12-08T10:30:00.000Z');

    expect(list[0]).toMatchObject({ kept: true, expiresAt: null, hasVideo: false, videoBytes: null });
  });

  it('skips folders without meta.json and ignores stray files', async () => {
    await makeSession('smoke', null);
    await writeFile(join(root, '.gitkeep'), '');
    expect(await listSessions(opts)).toEqual([]);
  });

  it('reports unfinished sessions as recording (active) or partial (cut off)', async () => {
    await makeSession('a', { startedAt: '2026-12-08T10:00:00.000Z' });
    await makeSession('b', { startedAt: '2026-12-07T10:00:00.000Z' }, { 'markers.jsonl': JSON.stringify(marker(1, 'x')) + '\n' });
    const list = await listSessions({ ...opts, activeId: 'a' });
    expect(list[0]).toMatchObject({ id: 'a', status: 'recording', expiresAt: null, durationSec: null });
    expect(list[1]).toMatchObject({ id: 'b', status: 'partial', markerCount: 1 });
    expect(list[1]!.expiresAt).toBe('2026-12-14T10:00:00.000Z');
  });

  it('returns nothing when the recordings folder does not exist', async () => {
    expect(await listSessions({ ...opts, recordingsDir: join(root, 'missing') })).toEqual([]);
  });
});

describe('getSession', () => {
  it('reads markers from markers.jsonl, tolerating a torn last line, sorted by video time', async () => {
    const lines = [
      JSON.stringify(marker(2, '2026-12-08T10:05:00.000Z')),
      JSON.stringify(marker(1, '2026-12-08T10:01:00.000Z')),
      '{"seq":3,"gameT',
    ].join('\n');
    await makeSession(
      's',
      { startedAt: '2026-12-08T10:00:00.000Z', endedAt: '2026-12-08T10:30:00.000Z', markerCount: 99 },
      { 'markers.jsonl': lines, 'markers.json': '[]', 'video.mp4': 'v' },
    );
    const s = await getSession(opts, 's');
    expect(s.markers.map((m) => [m.seq, m.videoTimeSec])).toEqual([
      [1, 60],
      [2, 300],
    ]);
    expect(s.markerCount).toBe(2);
    expect(s.mediaUrl).toBe('lr-media://session/s/video');
  });

  it('falls back to markers.json and has no media URL without a video', async () => {
    await makeSession('s', { startedAt: '2026-12-08T10:00:00.000Z' }, { 'markers.json': JSON.stringify([marker(1, '2026-12-08T10:00:30.000Z')]) });
    const s = await getSession(opts, 's');
    expect(s.markers).toHaveLength(1);
    expect(s.mediaUrl).toBeNull();
  });

  it('rejects unknown sessions', async () => {
    await expect(getSession(opts, 'nope')).rejects.toThrow(LibraryError);
  });
});

describe('markerVideoTime', () => {
  it('prefers videoTimeSec, else wall time since start, never negative', () => {
    const start = '2026-12-08T10:00:00.000Z';
    expect(markerVideoTime(marker(1, '2026-12-08T10:00:10.000Z', { videoTimeSec: 42 }), start)).toBe(42);
    expect(markerVideoTime(marker(1, '2026-12-08T10:00:10.000Z'), start)).toBe(10);
    expect(markerVideoTime(marker(1, '2026-12-08T09:59:58.000Z'), start)).toBe(0);
    expect(markerVideoTime(marker(1, 'garbage'), start)).toBe(0);
  });
});

describe('setKept', () => {
  it('persists the flag in meta.json, keeping the other fields', async () => {
    const dir = await makeSession('s', { id: 's', startedAt: '2026-12-08T10:00:00.000Z', endedAt: '2026-12-08T10:30:00.000Z' });
    const kept = await setKept(opts, 's', true);
    expect(kept).toMatchObject({ kept: true, expiresAt: null });
    const meta = JSON.parse(await readFile(join(dir, 'meta.json'), 'utf8')) as Record<string, unknown>;
    expect(meta).toMatchObject({ id: 's', kept: true, endedAt: '2026-12-08T10:30:00.000Z' });
    expect(existsSync(join(dir, 'meta.json.tmp'))).toBe(false);

    const released = await setKept(opts, 's', false);
    expect(released.expiresAt).toBe('2026-12-15T10:30:00.000Z');
  });
});

describe('deleteSession', () => {
  it('removes the session folder', async () => {
    const dir = await makeSession('s', { startedAt: '2026-12-08T10:00:00.000Z' }, { 'video.mkv': 'v' });
    await deleteSession(opts, 's');
    expect(existsSync(dir)).toBe(false);
  });

  it('refuses the session being recorded', async () => {
    const dir = await makeSession('s', { startedAt: '2026-12-08T10:00:00.000Z' });
    await expect(deleteSession({ ...opts, activeId: 's' }, 's')).rejects.toThrow(LibraryError);
    expect(existsSync(dir)).toBe(true);
  });

  it('refuses folders that are not sessions', async () => {
    const dir = await makeSession('notes', null, { 'a.txt': 'keep me' });
    await expect(deleteSession(opts, 'notes')).rejects.toThrow(LibraryError);
    expect(existsSync(dir)).toBe(true);
  });

  it('refuses a session a clip is being cut from', async () => {
    const dir = await makeSession('s', { startedAt: '2026-12-08T10:00:00.000Z' }, { 'video.mkv': 'v' });
    await expect(deleteSession({ ...opts, busyIds: new Set(['s']) }, 's')).rejects.toThrow(/clip is being made/);
    expect(existsSync(join(dir, 'video.mkv'))).toBe(true);
  });
});

describe('setTitle', () => {
  it('names a session, cleaning the name, and clears it when empty', async () => {
    const dir = await makeSession('s', { id: 's', startedAt: '2026-12-08T10:00:00.000Z', kept: true });
    expect((await listSessions(opts))[0]!.title).toBeNull();
    expect((await setTitle(opts, 's', '  Comeback\tgame  ')).title).toBe('Comeback game');
    expect((await listSessions(opts))[0]).toMatchObject({ title: 'Comeback game', kept: true });
    expect((await setTitle(opts, 's', ' ')).title).toBeNull();
    const meta = JSON.parse(await readFile(join(dir, 'meta.json'), 'utf8')) as Record<string, unknown>;
    expect(meta).not.toHaveProperty('title');
    expect(meta).toMatchObject({ kept: true });
  });

  it('keeps a name given while the match was recording when the recorder finishes the session', async () => {
    const dir = await makeSession('s', { id: 's', startedAt: '2026-12-08T10:00:00.000Z' });
    await setTitle(opts, 's', 'Live one');
    await finalizeSession({ id: 's', dir, startedAt: '2026-12-08T10:00:00.000Z', markers: [] }, { endedAt: '2026-12-08T10:30:00.000Z', markerCount: 0 });
    expect((await getSession(opts, 's')).title).toBe('Live one');
  });

  it('rejects unknown sessions', async () => {
    await expect(setTitle(opts, 'missing', 'x')).rejects.toThrow(LibraryError);
  });
});
