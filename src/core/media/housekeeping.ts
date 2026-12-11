// Applies the storage policy to the recordings folder: deletes what the
// limits say should go, and reports usage and free disk space.
import { statfs } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { LibrarySession, StorageInfo } from '../../gui/protocol.js';
import { deleteSession, listSessions, type LibraryOptions } from './library.js';
import {
  TYPICAL_MATCH_SEC,
  bytesPerSecond,
  diskLevel,
  limitExceedsDisk,
  planCleanup,
  type CleanupItem,
  type StoragePolicy,
} from './storage.js';

export interface DiskSpace {
  freeBytes: number;
  diskBytes: number;
}

/** Free space on the drive holding `dir` (or its nearest existing parent). */
export async function diskSpace(dir: string): Promise<DiskSpace | null> {
  let d = dir;
  for (;;) {
    try {
      const s = await statfs(d);
      return { freeBytes: s.bavail * s.bsize, diskBytes: s.blocks * s.bsize };
    } catch {
      const parent = dirname(d);
      if (parent === d) return null;
      d = parent;
    }
  }
}

export function summarizeStorage(
  sessions: readonly LibrarySession[],
  disk: DiskSpace | null,
  recordingsDir: string,
  policy: StoragePolicy,
  now: Date,
): StorageInfo {
  let usedBytes = 0;
  let keptBytes = 0;
  for (const s of sessions) {
    if (s.kept) keptBytes += s.videoBytes ?? 0;
    else usedBytes += s.videoBytes ?? 0;
  }
  const freeBytes = disk?.freeBytes ?? null;
  const matchBytes = Math.round(bytesPerSecond(sessions) * TYPICAL_MATCH_SEC);
  return {
    recordingsDir,
    usedBytes,
    keptBytes,
    maxStorageBytes: policy.maxStorageBytes,
    maxAgeHours: policy.maxAgeHours,
    freeBytes,
    diskBytes: disk?.diskBytes ?? null,
    matchBytes,
    level: diskLevel(freeBytes, matchBytes),
    limitExceedsDisk: limitExceedsDisk(freeBytes, usedBytes, policy.maxStorageBytes),
    checkedAt: now.toISOString(),
  };
}

export type DiskSpaceReader = (dir: string) => Promise<DiskSpace | null>;

export async function readStorage(
  opts: LibraryOptions,
  policy: StoragePolicy,
  readDisk: DiskSpaceReader = diskSpace,
): Promise<StorageInfo> {
  const now = opts.now?.() ?? new Date();
  const [sessions, disk] = await Promise.all([listSessions(opts), readDisk(opts.recordingsDir)]);
  return summarizeStorage(sessions, disk, opts.recordingsDir, policy, now);
}

export interface CleanupResult {
  deleted: CleanupItem[];
  /** Usually a video the player still has open; retried on the next sweep. */
  failed: { id: string; error: string }[];
}

export async function runCleanup(opts: LibraryOptions, policy: StoragePolicy): Promise<CleanupResult> {
  const now = opts.now?.() ?? new Date();
  const plan = planCleanup(await listSessions(opts), policy, now);
  const result: CleanupResult = { deleted: [], failed: [] };
  for (const item of plan) {
    try {
      await deleteSession(opts, item.id);
      result.deleted.push(item);
    } catch (err) {
      result.failed.push({ id: item.id, error: (err as Error).message });
    }
  }
  return result;
}
