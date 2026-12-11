// Storage policy: which recordings to delete, and whether the disk has room
// for the next match. Pure functions only; the file system side lives in
// housekeeping.ts.
import type { DiskLevel, LibrarySession } from '../../gui/protocol.js';

export const GB = 1024 ** 3;
const HOUR_MS = 3_600_000;

export interface StoragePolicy {
  /** Recordings that aren't kept are deleted this long after they end. */
  maxAgeHours: number;
  /** Recordings that aren't kept may use at most this much; the oldest go first. */
  maxStorageBytes: number;
}

export interface CleanupItem {
  id: string;
  reason: 'age' | 'size';
  bytes: number;
}

/** Below this much free space we stop recording rather than let the disk fill mid-match. */
export const CRITICAL_FREE_BYTES = 2 * GB;
/** Used until there are finished recordings to measure (about 1080p60 x264 at "High"). */
export const DEFAULT_BYTES_PER_SEC = (6 * GB) / 3600;
/** A long-ish match, used to size the "room for the next match" check. */
export const TYPICAL_MATCH_SEC = 40 * 60;

function time(iso: string | null): number {
  return iso ? Date.parse(iso) : NaN;
}

/** When a recording that isn't kept expires; null for kept or live recordings. */
export function expiryFor(
  s: Pick<LibrarySession, 'startedAt' | 'endedAt' | 'kept' | 'status'>,
  maxAgeHours: number,
): string | null {
  if (s.kept || s.status === 'recording') return null;
  const end = time(s.endedAt);
  const base = Number.isFinite(end) ? end : time(s.startedAt);
  return Number.isFinite(base) ? new Date(base + maxAgeHours * HOUR_MS).toISOString() : null;
}

const bytesOf = (s: LibrarySession) => s.videoBytes ?? 0;

/**
 * Recordings to delete, oldest first: every expired one, then the oldest
 * remaining ones until what isn't kept fits under the size limit. Kept and
 * live recordings are never chosen (the live one still counts toward the limit).
 */
export function planCleanup(sessions: readonly LibrarySession[], policy: StoragePolicy, now: Date): CleanupItem[] {
  const candidates = sessions
    .filter((s) => !s.kept && s.status !== 'recording')
    .sort((a, b) => (a.startedAt < b.startedAt ? -1 : a.startedAt > b.startedAt ? 1 : 0));

  const out: CleanupItem[] = [];
  const chosen = new Set<string>();
  for (const s of candidates) {
    const exp = expiryFor(s, policy.maxAgeHours);
    if (exp && Date.parse(exp) <= now.getTime()) {
      out.push({ id: s.id, reason: 'age', bytes: bytesOf(s) });
      chosen.add(s.id);
    }
  }

  let used = sessions.filter((s) => !s.kept && !chosen.has(s.id)).reduce((sum, s) => sum + bytesOf(s), 0);
  for (const s of candidates) {
    if (used <= policy.maxStorageBytes) break;
    if (chosen.has(s.id) || bytesOf(s) === 0) continue;
    out.push({ id: s.id, reason: 'size', bytes: bytesOf(s) });
    chosen.add(s.id);
    used -= bytesOf(s);
  }
  return out;
}

/** Median recording rate of finished matches (bytes per second), or the default without any. */
export function bytesPerSecond(sessions: readonly LibrarySession[]): number {
  const rates = sessions
    .filter((s) => s.status === 'ready' && s.videoBytes && s.durationSec && s.durationSec >= 120)
    .map((s) => s.videoBytes! / s.durationSec!)
    .sort((a, b) => a - b);
  if (rates.length === 0) return DEFAULT_BYTES_PER_SEC;
  const mid = Math.floor(rates.length / 2);
  return rates.length % 2 ? rates[mid]! : (rates[mid - 1]! + rates[mid]!) / 2;
}

/** critical: under the floor, recording stops. low: the next match may not fit. */
export function diskLevel(freeBytes: number | null, matchBytes: number): DiskLevel {
  if (freeBytes === null) return 'ok';
  if (freeBytes < CRITICAL_FREE_BYTES) return 'critical';
  if (freeBytes < matchBytes + CRITICAL_FREE_BYTES) return 'low';
  return 'ok';
}

/** True when the disk would fill up before the size limit starts deleting old recordings. */
export function limitExceedsDisk(freeBytes: number | null, usedBytes: number, maxStorageBytes: number): boolean {
  if (freeBytes === null) return false;
  return maxStorageBytes - usedBytes > freeBytes - CRITICAL_FREE_BYTES;
}
