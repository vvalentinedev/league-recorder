import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GB } from '../../src/core/media/storage.js';
import { Housekeeper, type HousekeeperDeps } from '../../src/gui/housekeeper.js';
import type { LibraryChange, ServiceGuiEvent, StorageInfo } from '../../src/gui/protocol.js';

const NOW = new Date('2026-12-10T12:00:00.000Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

let root: string;
let events: ServiceGuiEvent[];
let freeGb: number;
let recording: boolean;

async function makeSession(id: string, endedHoursAgo: number, bytes: number, kept = false) {
  const dir = join(root, id);
  await mkdir(dir, { recursive: true });
  const meta = { id, startedAt: hoursAgo(endedHoursAgo + 0.5), endedAt: hoursAgo(endedHoursAgo), kept };
  await writeFile(join(dir, 'meta.json'), JSON.stringify(meta));
  if (bytes) await writeFile(join(dir, 'video.mkv'), Buffer.alloc(bytes));
  return dir;
}

function makeKeeper() {
  const notify = vi.fn<(title: string, body: string) => void>();
  const stopRecording = vi.fn<(reason: string) => Promise<void>>(() => Promise.resolve());
  const deps: HousekeeperDeps = {
    options: () => ({ recordingsDir: root, maxAgeHours: 48, now: () => NOW }),
    policy: () => ({ maxAgeHours: 48, maxStorageBytes: 3000 }),
    isRecording: () => recording,
    stopRecording,
    emit: (e: ServiceGuiEvent) => void events.push(e),
    notify,
    diskSpace: () => Promise.resolve({ freeBytes: freeGb * GB, diskBytes: 500 * GB }),
  };
  return { keeper: new Housekeeper(deps), deps: { notify, stopRecording } };
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'lr-hk-'));
  events = [];
  freeGb = 200;
  recording = false;
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('Housekeeper.sweep', () => {
  it('deletes by age and size, keeps kept ones, and reports what changed', async () => {
    const fresh = await makeSession('fresh', 1, 1000);
    const older = await makeSession('older', 2, 2500);
    const old = await makeSession('old', 60, 10);
    const kept = await makeSession('kept', 90, 5000, true);
    const { keeper } = makeKeeper();

    const info = await keeper.sweep('test');

    expect(existsSync(old)).toBe(false); // past 48 h
    expect(existsSync(older)).toBe(false); // 3500 bytes > 3000 limit: oldest goes
    expect(existsSync(fresh)).toBe(true);
    expect(existsSync(kept)).toBe(true);
    expect(info).toMatchObject<Partial<StorageInfo>>({ usedBytes: 1000, keptBytes: 5000, level: 'ok' });

    const lib = events.find((e) => e.kind === 'library');
    expect((lib?.data as LibraryChange).ids.sort()).toEqual(['old', 'older']);
    expect(events.some((e) => e.kind === 'storage')).toBe(true);
    expect(events.find((e) => e.kind === 'log')?.message).toMatch(/deleted 2 recording/);
  });

  it('emits no library change when nothing is deleted', async () => {
    await makeSession('fresh', 1, 10);
    await makeKeeper().keeper.sweep('test');
    expect(events.map((e) => e.kind)).toEqual(['storage']);
  });
});

describe('disk warnings', () => {
  it('warns once when space gets low, not on every check', async () => {
    freeGb = 5; // under one estimated match (~4 GB) + the 2 GB floor
    const { keeper, deps } = makeKeeper();
    expect((await keeper.check()).level).toBe('low');
    await keeper.check();
    expect(deps.notify).toHaveBeenCalledTimes(1);
    expect(deps.notify.mock.calls[0]![0]).toBe('Low disk space');
  });

  it('stops a recording when the disk is nearly full', async () => {
    freeGb = 1;
    recording = true;
    const { keeper, deps } = makeKeeper();
    await keeper.check();
    expect(deps.stopRecording).toHaveBeenCalledWith('disk almost full');
    expect(deps.notify.mock.calls[0]![0]).toBe('Recording stopped');
  });

  it('refuses to start a recording on a nearly full disk, after trying to make room', async () => {
    const old = await makeSession('old', 60, 10);
    freeGb = 1;
    const { keeper, deps } = makeKeeper();
    expect(await keeper.canStart()).toBe(false);
    expect(existsSync(old)).toBe(false);
    expect(deps.notify).toHaveBeenCalledWith('Not recording this match', expect.stringContaining('almost full'));

    freeGb = 100;
    expect(await keeper.canStart()).toBe(true);
  });
});
