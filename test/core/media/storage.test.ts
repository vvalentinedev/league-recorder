import { describe, expect, it } from 'vitest';
import type { LibrarySession } from '../../../src/gui/protocol.js';
import {
  CRITICAL_FREE_BYTES,
  DEFAULT_BYTES_PER_SEC,
  GB,
  bytesPerSecond,
  diskLevel,
  expiryFor,
  limitExceedsDisk,
  planCleanup,
} from '../../../src/core/media/storage.js';

const NOW = new Date('2026-12-10T12:00:00.000Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

/** A finished 30-minute recording that ended `endedHoursAgo` hours before NOW. */
function session(id: string, endedHoursAgo: number, gb: number, extra: Partial<LibrarySession> = {}): LibrarySession {
  return {
    id,
    title: null,
    startedAt: hoursAgo(endedHoursAgo + 0.5),
    endedAt: hoursAgo(endedHoursAgo),
    durationSec: 1800,
    markerCount: 0,
    hasVideo: gb > 0,
    videoBytes: gb > 0 ? gb * GB : null,
    kept: false,
    expiresAt: null,
    status: 'ready',
    match: { mode: null, result: null, placement: null, champion: null },
    ...extra,
  };
}

const policy = { maxAgeHours: 48, maxStorageBytes: 50 * GB };
const ids = (items: { id: string }[]) => items.map((i) => i.id);

describe('expiryFor', () => {
  it('counts from the end of the match, else its start', () => {
    expect(expiryFor(session('a', 1, 1), 48)).toBe(hoursAgo(1 - 48));
    expect(expiryFor({ startedAt: hoursAgo(5), endedAt: null, kept: false, status: 'partial' }, 48)).toBe(hoursAgo(5 - 48));
  });

  it('never expires kept or live recordings', () => {
    expect(expiryFor(session('a', 1, 1, { kept: true }), 48)).toBeNull();
    expect(expiryFor({ startedAt: hoursAgo(1), endedAt: null, kept: false, status: 'recording' }, 48)).toBeNull();
  });
});

describe('planCleanup', () => {
  it('deletes nothing within both limits', () => {
    expect(planCleanup([session('a', 1, 5), session('b', 47, 5)], policy, NOW)).toEqual([]);
  });

  it('deletes recordings past the age limit', () => {
    const plan = planCleanup([session('new', 1, 1), session('old', 49, 2), session('older', 100, 0)], policy, NOW);
    expect(plan).toEqual([
      { id: 'older', reason: 'age', bytes: 0 },
      { id: 'old', reason: 'age', bytes: 2 * GB },
    ]);
  });

  it('deletes the oldest recordings until the rest fit under the size limit', () => {
    const sessions = [session('d', 1, 20), session('c', 2, 20), session('b', 3, 20), session('a', 4, 20)];
    const plan = planCleanup(sessions, policy, NOW);
    expect(plan).toEqual([
      { id: 'a', reason: 'size', bytes: 20 * GB },
      { id: 'b', reason: 'size', bytes: 20 * GB },
    ]);
  });

  it('counts age deletions before deciding what the size limit needs', () => {
    const sessions = [session('new', 1, 30), session('mid', 10, 15), session('old', 60, 30)];
    expect(ids(planCleanup(sessions, policy, NOW))).toEqual(['old']);
  });

  it('never deletes kept recordings, and they do not count toward the limit', () => {
    const sessions = [session('kept', 100, 500, { kept: true }), session('a', 2, 30), session('b', 1, 10)];
    expect(planCleanup(sessions, policy, NOW)).toEqual([]);
  });

  it('never deletes the live recording, but counts it toward the limit', () => {
    const live = session('live', 0, 30, { endedAt: null, status: 'recording', startedAt: hoursAgo(100) });
    const plan = planCleanup([live, session('a', 2, 30)], policy, NOW);
    expect(ids(plan)).toEqual(['a']);
  });

  it('stops when only undeletable recordings are left over the limit', () => {
    const live = session('live', 0, 80, { endedAt: null, status: 'recording' });
    expect(ids(planCleanup([live, session('a', 2, 1)], policy, NOW))).toEqual(['a']);
  });

  it('cleans up unfinished (partial) recordings too', () => {
    const partial = session('p', 0, 1, { endedAt: null, status: 'partial', startedAt: hoursAgo(60) });
    expect(planCleanup([partial], policy, NOW)).toEqual([{ id: 'p', reason: 'age', bytes: GB }]);
  });
});

describe('bytesPerSecond', () => {
  it('uses the median rate of finished recordings', () => {
    const s = [
      session('a', 1, 1, { durationSec: 1000, videoBytes: 1000 * 100 }),
      session('b', 2, 1, { durationSec: 1000, videoBytes: 1000 * 300 }),
      session('c', 3, 1, { durationSec: 1000, videoBytes: 1000 * 200 }),
      session('short', 4, 1, { durationSec: 30, videoBytes: 30 * 9999 }),
      session('partial', 5, 1, { status: 'partial', durationSec: null }),
    ];
    expect(bytesPerSecond(s)).toBe(200);
  });

  it('falls back to a default without history', () => {
    expect(bytesPerSecond([])).toBe(DEFAULT_BYTES_PER_SEC);
  });
});

describe('disk checks', () => {
  it('rates free space against the next match', () => {
    expect(diskLevel(null, 5 * GB)).toBe('ok');
    expect(diskLevel(100 * GB, 5 * GB)).toBe('ok');
    expect(diskLevel(CRITICAL_FREE_BYTES + 4 * GB, 5 * GB)).toBe('low');
    expect(diskLevel(CRITICAL_FREE_BYTES - 1, 5 * GB)).toBe('critical');
  });

  it('flags a size limit the disk cannot hold', () => {
    expect(limitExceedsDisk(100 * GB, 10 * GB, 50 * GB)).toBe(false);
    expect(limitExceedsDisk(30 * GB, 10 * GB, 50 * GB)).toBe(true);
    expect(limitExceedsDisk(null, 0, 50 * GB)).toBe(false);
  });
});
