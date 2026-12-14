// Clip library: parts of recordings cut into their own videos. Each clip is a
// folder in the clips folder (apart from the recordings, so storage limits
// never touch them) holding clip.mp4, thumb.jpg and meta.json. A clip copies
// everything it shows from its recording, which is usually deleted later.
// No electron imports: the same code backs the GUI and the tests.
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ClipDetail, ClipSummary, SessionMarker } from '../../gui/protocol.js';
import { cleanTitle } from './library.js';

export interface ClipsOptions {
  clipsDir: string;
  /** Clips being made right now (or queued). A clip left 'processing' without a job was interrupted. */
  activeIds?: ReadonlySet<string>;
}

export class ClipError extends Error {}

export const CLIP_VIDEO = 'clip.mp4';
export const CLIP_THUMB = 'thumb.jpg';

const CLIP_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/** Validate a renderer-supplied clip id and return its folder. Ids are single path segments. */
export function clipDir(clipsDir: string, id: unknown): string {
  if (typeof id !== 'string' || !CLIP_ID.test(id) || id.includes('..')) throw new ClipError('Invalid clip id');
  return join(clipsDir, id);
}

export interface ClipMeta {
  id: string;
  title: string;
  createdAt: string;
  status: ClipSummary['status'];
  error?: string;
  startSec: number;
  endSec: number;
  source: ClipSummary['source'];
  markers: SessionMarker[];
}

const num = (v: unknown, fallback = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const str = (v: unknown) => (typeof v === 'string' ? v : '');

function isMarker(v: unknown): v is SessionMarker {
  if (!v || typeof v !== 'object') return false;
  const m = v as Record<string, unknown>;
  return typeof m.seq === 'number' && typeof m.type === 'string' && typeof m.videoTimeSec === 'number';
}

async function readClipMeta(dir: string): Promise<ClipMeta | null> {
  const raw = await readFile(join(dir, 'meta.json'), 'utf8').catch(() => null);
  if (raw === null) return null;
  let m: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    m = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const src = (m.source && typeof m.source === 'object' ? m.source : {}) as Record<string, unknown>;
  const status = m.status === 'processing' || m.status === 'failed' ? m.status : 'ready';
  return {
    id: str(m.id),
    title: cleanTitle(m.title) ?? 'Clip',
    createdAt: str(m.createdAt),
    status,
    ...(typeof m.error === 'string' ? { error: m.error } : {}),
    startSec: num(m.startSec),
    endSec: num(m.endSec),
    source: { sessionId: str(src.sessionId), startedAt: str(src.startedAt), title: cleanTitle(src.title) },
    markers: Array.isArray(m.markers) ? m.markers.filter(isMarker) : [],
  };
}

async function writeClipMeta(dir: string, meta: ClipMeta): Promise<void> {
  const tmp = join(dir, 'meta.json.tmp');
  await writeFile(tmp, JSON.stringify(meta, null, 2));
  await rename(tmp, join(dir, 'meta.json'));
}

async function fileSize(file: string): Promise<number | null> {
  const s = await stat(file).catch(() => null);
  return s?.isFile() ? s.size : null;
}

async function summarize(dir: string, id: string, meta: ClipMeta, opts: ClipsOptions): Promise<ClipSummary> {
  const videoBytes = await fileSize(join(dir, CLIP_VIDEO));
  const thumb = await stat(join(dir, CLIP_THUMB)).catch(() => null);
  let status = meta.status;
  let error = meta.error ?? null;
  if (status === 'processing' && !opts.activeIds?.has(id)) {
    status = 'failed';
    error = 'Interrupted: the app closed while this clip was being made.';
  } else if (status === 'ready' && videoBytes === null) {
    status = 'failed';
    error = 'The video file is missing from the clip folder.';
  }
  const ready = status === 'ready';
  return {
    id,
    title: meta.title,
    createdAt: meta.createdAt || new Date((await stat(dir)).mtimeMs).toISOString(),
    status,
    error,
    startSec: meta.startSec,
    endSec: meta.endSec,
    durationSec: Math.max(0, meta.endSec - meta.startSec),
    hasVideo: ready && videoBytes !== null,
    videoBytes: ready ? videoBytes : null,
    markerCount: meta.markers.length,
    // The mtime changes the URL when a thumbnail is replaced, so the list never shows a stale one.
    thumbUrl: thumb?.isFile() ? `lr-media://clip/${encodeURIComponent(id)}/thumb?v=${Math.round(thumb.mtimeMs)}` : null,
    source: meta.source,
  };
}

/** All clips, newest first. Folders without a meta.json are not clips and are skipped. */
export async function listClips(opts: ClipsOptions): Promise<ClipSummary[]> {
  const entries = await readdir(opts.clipsDir).catch(() => [] as string[]);
  const out: ClipSummary[] = [];
  for (const name of entries) {
    if (!CLIP_ID.test(name)) continue;
    const dir = join(opts.clipsDir, name);
    const meta = await readClipMeta(dir);
    if (meta) out.push(await summarize(dir, name, meta, opts));
  }
  out.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  return out;
}

export async function getClip(opts: ClipsOptions, id: unknown): Promise<ClipDetail> {
  const dir = clipDir(opts.clipsDir, id);
  const meta = await readClipMeta(dir);
  if (!meta) throw new ClipError('Clip not found');
  const summary = await summarize(dir, id as string, meta, opts);
  return {
    ...summary,
    markers: [...meta.markers].sort((a, b) => a.videoTimeSec - b.videoTimeSec),
    mediaUrl: summary.hasVideo ? `lr-media://clip/${encodeURIComponent(summary.id)}/video` : null,
  };
}

/** The markers inside [startSec, endSec], timed from startSec. */
export function clipMarkers(markers: readonly SessionMarker[], startSec: number, endSec: number): SessionMarker[] {
  return markers
    .filter((m) => m.videoTimeSec >= startSec && m.videoTimeSec <= endSec)
    .map((m) => ({ ...m, videoTimeSec: Math.round((m.videoTimeSec - startSec) * 1000) / 1000 }));
}

export type NewClip = Omit<ClipMeta, 'id' | 'createdAt' | 'status' | 'error'>;

/** Make the clip's folder and its meta.json (status processing). The id is the creation time. */
export async function createClipFolder(opts: ClipsOptions, init: NewClip, now: Date = new Date()): Promise<{ id: string; dir: string; meta: ClipMeta }> {
  await mkdir(opts.clipsDir, { recursive: true });
  const base = now.toISOString().replace(/[:.]/g, '-');
  for (let n = 0; n < 100; n++) {
    const id = n === 0 ? base : `${base}-${n}`;
    const dir = join(opts.clipsDir, id);
    try {
      await mkdir(dir); // not recursive: fails if a clip made in the same millisecond took the name
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw err;
    }
    const meta: ClipMeta = { ...init, title: cleanTitle(init.title) ?? 'Clip', id, createdAt: now.toISOString(), status: 'processing' };
    await writeClipMeta(dir, meta);
    return { id, dir, meta };
  }
  throw new ClipError('Could not pick a folder name for the clip');
}

export async function updateClip(
  opts: ClipsOptions,
  id: unknown,
  patch: Partial<Pick<ClipMeta, 'status' | 'error' | 'title'>>,
): Promise<ClipSummary> {
  const dir = clipDir(opts.clipsDir, id);
  const meta = await readClipMeta(dir);
  if (!meta) throw new ClipError('Clip not found');
  const next: ClipMeta = { ...meta, ...patch, id: id as string };
  if (patch.status && patch.status !== 'failed') delete next.error;
  await writeClipMeta(dir, next);
  return summarize(dir, id as string, next, opts);
}

/** Rename a clip; an empty title falls back to "Clip". */
export function renameClip(opts: ClipsOptions, id: unknown, title: string): Promise<ClipSummary> {
  return updateClip(opts, id, { title: cleanTitle(title) ?? 'Clip' });
}

export async function deleteClip(opts: ClipsOptions, id: unknown): Promise<void> {
  const dir = clipDir(opts.clipsDir, id);
  if (opts.activeIds?.has(id as string)) throw new ClipError('This clip is still being made');
  if (!(await readClipMeta(dir))) throw new ClipError('Clip not found');
  // The player may still hold the video open for a moment; Windows reports EBUSY until it lets go.
  await rm(dir, { recursive: true, maxRetries: 5, retryDelay: 200 });
}

/** Remove a clip folder whatever state it's in (a cancelled or failed job's leftovers). */
export async function removeClipFolder(opts: ClipsOptions, id: unknown): Promise<void> {
  await rm(clipDir(opts.clipsDir, id), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
