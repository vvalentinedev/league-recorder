// Session library: reads, keeps and deletes the session folders the recorder
// writes. The folders are the source of truth; nothing here is cached.
// No electron imports: the same code backs the GUI and the tests.
import { readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { LibrarySession, MatchSummary, SessionDetail, SessionMarker } from '../../gui/protocol.js';
import { isChampionKey, modeLabel } from '../../lol/match-info.js';
import type { GameInfo } from '../../lol/types.js';
import { expiryFor } from './storage.js';

export interface LibraryOptions {
  recordingsDir: string;
  /** Recordings that aren't kept expire this many hours after they end. */
  maxAgeHours: number;
  /** The session the recorder is writing right now, if any. */
  activeId?: string | null;
  /** Sessions a clip is being cut from: they can't be deleted until it's done. */
  busyIds?: ReadonlySet<string>;
  /** Where a champion's cached icon is (it may not exist yet); without it no icons are shown. */
  championIcon?: (key: string) => string | null;
  now?: () => Date;
}

export class LibraryError extends Error {}

const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const VIDEO_FILE = /^video\.(mp4|mkv|webm|mov)$/i;

/** Validate a renderer-supplied session id and return its folder. Ids are single path segments. */
export function sessionDir(recordingsDir: string, id: unknown): string {
  if (typeof id !== 'string' || !SESSION_ID.test(id) || id.includes('..')) {
    throw new LibraryError('Invalid session id');
  }
  return join(recordingsDir, id);
}

type Meta = Record<string, unknown>;

export async function readMeta(dir: string): Promise<Meta | null> {
  const raw = await readFile(join(dir, 'meta.json'), 'utf8').catch(() => null);
  if (raw === null) return null;
  try {
    const m = JSON.parse(raw) as unknown;
    return m && typeof m === 'object' && !Array.isArray(m) ? (m as Meta) : null;
  } catch {
    return null;
  }
}

/** Find the session's video inside its own folder (never a path taken from meta.json). */
export async function findSessionVideo(dir: string): Promise<string | null> {
  const entries = await readdir(dir).catch(() => [] as string[]);
  const name = entries.find((e) => VIDEO_FILE.test(e));
  return name ? join(dir, name) : null;
}

interface RawMarker {
  seq: number;
  gameTime: number;
  wallTime: string;
  type: string;
  summary: string;
  videoTimeSec?: number;
}

function isRawMarker(v: unknown): v is RawMarker {
  if (!v || typeof v !== 'object') return false;
  const m = v as Record<string, unknown>;
  return typeof m.seq === 'number' && typeof m.gameTime === 'number' && typeof m.type === 'string';
}

/** markers.jsonl is append-only and survives crashes; markers.json is the fallback. */
async function readMarkers(dir: string): Promise<RawMarker[]> {
  const jsonl = await readFile(join(dir, 'markers.jsonl'), 'utf8').catch(() => null);
  if (jsonl !== null) {
    const out: RawMarker[] = [];
    for (const line of jsonl.split('\n')) {
      if (!line.trim()) continue;
      try {
        const m = JSON.parse(line) as unknown;
        if (isRawMarker(m)) out.push(m);
      } catch {
        /* a torn last line after a crash */
      }
    }
    return out;
  }
  const json = await readFile(join(dir, 'markers.json'), 'utf8').catch(() => null);
  if (json === null) return [];
  try {
    const arr = JSON.parse(json) as unknown;
    return Array.isArray(arr) ? arr.filter(isRawMarker) : [];
  } catch {
    return [];
  }
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v ? v : null;
}

/** A user-given name: one line, at most 100 characters; empty means none. */
export function cleanTitle(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = Array.from(v, (c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? ' ' : c))
    .join('')
    .trim()
    .slice(0, 100);
  return t || null;
}

async function matchSummary(meta: Meta, opts: LibraryOptions): Promise<MatchSummary> {
  const game: GameInfo = meta.game && typeof meta.game === 'object' && !Array.isArray(meta.game) ? (meta.game as GameInfo) : {};
  const result = game.result === 'win' || game.result === 'loss' || game.result === 'remake' ? game.result : null;
  const placement = typeof game.placement === 'number' && game.placement >= 1 && game.placement <= 8 ? game.placement : null;
  let champion: MatchSummary['champion'] = null;
  const key = game.champion?.key;
  if (isChampionKey(key)) {
    const icon = opts.championIcon?.(key);
    const hasIcon = icon ? await stat(icon).then((s) => s.isFile(), () => false) : false;
    const name = typeof game.champion?.name === 'string' && game.champion.name ? game.champion.name : key;
    champion = { key, name, iconUrl: hasIcon ? `lr-media://champion/${key}/icon` : null };
  }
  return {
    mode: modeLabel({
      queueId: typeof game.queueId === 'number' ? game.queueId : undefined,
      gameMode: typeof game.gameMode === 'string' ? game.gameMode : undefined,
    }),
    result,
    placement,
    champion,
  };
}

async function summarize(dir: string, id: string, meta: Meta, opts: LibraryOptions): Promise<LibrarySession> {
  const startedAt = str(meta.startedAt) ?? new Date((await stat(dir)).mtimeMs).toISOString();
  const endedAt = str(meta.endedAt);
  const kept = meta.kept === true;
  const status: LibrarySession['status'] = endedAt ? 'ready' : id === opts.activeId ? 'recording' : 'partial';

  const video = await findSessionVideo(dir);
  const videoBytes = video ? ((await stat(video).catch(() => null))?.size ?? null) : null;

  const start = Date.parse(startedAt);
  const end = endedAt ? Date.parse(endedAt) : NaN;
  const durationSec = Number.isFinite(end) && Number.isFinite(start) ? Math.max(0, Math.round((end - start) / 1000)) : null;

  const expiresAt = expiryFor({ startedAt, endedAt, kept, status }, opts.maxAgeHours);

  const markerCount = typeof meta.markerCount === 'number' ? meta.markerCount : (await readMarkers(dir)).length;

  return {
    id,
    title: cleanTitle(meta.title),
    startedAt,
    endedAt,
    durationSec,
    markerCount,
    hasVideo: video !== null,
    videoBytes,
    kept,
    expiresAt,
    status,
    match: await matchSummary(meta, opts),
  };
}

/** All sessions, newest first. Folders without a meta.json are not sessions and are skipped. */
export async function listSessions(opts: LibraryOptions): Promise<LibrarySession[]> {
  const entries = await readdir(opts.recordingsDir).catch(() => [] as string[]);
  const out: LibrarySession[] = [];
  for (const name of entries) {
    if (!SESSION_ID.test(name)) continue;
    const dir = join(opts.recordingsDir, name);
    const meta = await readMeta(dir);
    if (!meta) continue;
    out.push(await summarize(dir, name, meta, opts));
  }
  out.sort((a, b) => (a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0));
  return out;
}

/**
 * Where each marker sits in the video. Markers recorded before the video-offset
 * anchor existed fall back to wall time since the session started (the session
 * is created right after OBS confirms the recording started).
 */
export function markerVideoTime(m: RawMarker, startedAt: string): number {
  if (typeof m.videoTimeSec === 'number' && Number.isFinite(m.videoTimeSec)) return Math.max(0, m.videoTimeSec);
  const t = (Date.parse(m.wallTime) - Date.parse(startedAt)) / 1000;
  return Number.isFinite(t) ? Math.max(0, t) : 0;
}

export async function getSession(opts: LibraryOptions, id: unknown): Promise<SessionDetail> {
  const dir = sessionDir(opts.recordingsDir, id);
  const meta = await readMeta(dir);
  if (!meta) throw new LibraryError('Session not found');
  const summary = await summarize(dir, id as string, meta, opts);
  const markers: SessionMarker[] = (await readMarkers(dir))
    .map((m) => ({
      seq: m.seq,
      gameTime: m.gameTime,
      wallTime: typeof m.wallTime === 'string' ? m.wallTime : '',
      type: m.type,
      summary: typeof m.summary === 'string' ? m.summary : m.type,
      videoTimeSec: markerVideoTime(m, summary.startedAt),
    }))
    .sort((a, b) => a.videoTimeSec - b.videoTimeSec);
  return {
    ...summary,
    markerCount: markers.length,
    markers,
    mediaUrl: summary.hasVideo ? `lr-media://session/${encodeURIComponent(summary.id)}/video` : null,
  };
}

/** Write meta.json via a temp file so a crash never leaves it half-written. */
export async function writeMeta(dir: string, meta: Meta): Promise<void> {
  const tmp = join(dir, 'meta.json.tmp');
  await writeFile(tmp, JSON.stringify(meta, null, 2));
  await rename(tmp, join(dir, 'meta.json'));
}

export async function setKept(opts: LibraryOptions, id: unknown, kept: boolean): Promise<LibrarySession> {
  const dir = sessionDir(opts.recordingsDir, id);
  const meta = await readMeta(dir);
  if (!meta) throw new LibraryError('Session not found');
  const next = { ...meta, kept };
  await writeMeta(dir, next);
  return summarize(dir, id as string, next, opts);
}

/** Name a session; an empty title removes the name. */
export async function setTitle(opts: LibraryOptions, id: unknown, title: string): Promise<LibrarySession> {
  const dir = sessionDir(opts.recordingsDir, id);
  const meta = await readMeta(dir);
  if (!meta) throw new LibraryError('Session not found');
  const { title: _old, ...rest } = meta;
  const clean = cleanTitle(title);
  const next = clean ? { ...rest, title: clean } : rest;
  await writeMeta(dir, next);
  return summarize(dir, id as string, next, opts);
}

export async function deleteSession(opts: LibraryOptions, id: unknown): Promise<void> {
  const dir = sessionDir(opts.recordingsDir, id);
  if (id === opts.activeId) throw new LibraryError('This session is still recording');
  if (typeof id === 'string' && opts.busyIds?.has(id)) {
    throw new LibraryError('A clip is being made from this recording: delete it once the clip is done');
  }
  if (!(await readMeta(dir))) throw new LibraryError('Session not found');
  // The player may still hold the video open for a moment; Windows reports EBUSY until it lets go.
  await rm(dir, { recursive: true, maxRetries: 5, retryDelay: 200 });
}
