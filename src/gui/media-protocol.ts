// lr-media:// — serves videos (and clip thumbnails) to the renderer with range
// requests (seeking). URLs name an id, never a path:
//   lr-media://session/<id>/video
//   lr-media://clip/<id>/video
//   lr-media://clip/<id>/thumb
//   lr-media://champion/<key>/icon
// so the renderer can only reach those files inside session and clip folders,
// and the champion icon cache.
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { Readable } from 'node:stream';
import { protocol } from 'electron';
import { CLIP_THUMB, CLIP_VIDEO, clipDir } from '../core/media/clips.js';
import { findSessionVideo, sessionDir } from '../core/media/library.js';
import { parseRange } from '../core/media/range.js';

export const MEDIA_SCHEME = 'lr-media';

/** Must run before app 'ready'. */
export function registerMediaScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } },
  ]);
}

// Chromium's demuxer handles Matroska under the WebM type; H.264/AAC in MKV plays.
const MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.mov': 'video/mp4',
  '.mkv': 'video/webm',
  '.webm': 'video/webm',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
};

function text(status: number, body: string): Response {
  return new Response(body, { status, headers: { 'Content-Type': 'text/plain' } });
}

export interface MediaDirs {
  recordingsDir(): string;
  clipsDir(): string;
  /** A champion's cached icon, or null for a key that isn't one. */
  championIcon(key: string): string | null;
}

/** The file a media URL names, or null. Throws on a malformed id. */
async function resolveFile(host: string, id: string, what: string, dirs: MediaDirs): Promise<string | null> {
  if (host === 'session' && what === 'video') return findSessionVideo(sessionDir(dirs.recordingsDir(), id));
  if (host === 'clip' && what === 'video') return join(clipDir(dirs.clipsDir(), id), CLIP_VIDEO);
  if (host === 'clip' && what === 'thumb') return join(clipDir(dirs.clipsDir(), id), CLIP_THUMB);
  if (host === 'champion' && what === 'icon') return dirs.championIcon(id);
  return null;
}

export function handleMediaProtocol(dirs: MediaDirs): void {
  protocol.handle(MEDIA_SCHEME, async (req) => {
    const url = new URL(req.url);
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    if (parts.length !== 2) return text(404, 'not found');

    let file: string | null;
    try {
      file = await resolveFile(url.hostname, parts[0]!, parts[1]!, dirs);
    } catch {
      return text(400, 'bad id');
    }
    if (!file) return text(404, 'not found');
    const st = await stat(file).catch(() => null);
    if (!st?.isFile()) return text(404, 'not found');

    const size = st.size;
    const headers: Record<string, string> = {
      'Content-Type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
    };
    const range = parseRange(req.headers.get('range'), size);
    if (range === 'unsatisfiable') {
      return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } });
    }
    const start = range?.start ?? 0;
    const end = range?.end ?? size - 1;
    headers['Content-Length'] = String(end - start + 1);
    if (range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    if (req.method === 'HEAD' || size === 0) return new Response(null, { status: range ? 206 : 200, headers });

    const body = Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream<Uint8Array>;
    return new Response(body, { status: range ? 206 : 200, headers });
  });
}
