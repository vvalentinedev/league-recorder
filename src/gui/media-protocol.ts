// lr-media:// — serves session videos to the renderer with range requests
// (seeking). URLs name a session id, never a path:
//   lr-media://session/<id>/video
// so the renderer can only reach video files inside session folders.
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname } from 'node:path';
import { Readable } from 'node:stream';
import { protocol } from 'electron';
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
};

function text(status: number, body: string): Response {
  return new Response(body, { status, headers: { 'Content-Type': 'text/plain' } });
}

export function handleMediaProtocol(recordingsDir: () => string): void {
  protocol.handle(MEDIA_SCHEME, async (req) => {
    const url = new URL(req.url);
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    if (url.hostname !== 'session' || parts.length !== 2 || parts[1] !== 'video') return text(404, 'not found');

    let file: string | null;
    try {
      file = await findSessionVideo(sessionDir(recordingsDir(), parts[0]));
    } catch {
      return text(400, 'bad session id');
    }
    if (!file) return text(404, 'no video');
    const st = await stat(file).catch(() => null);
    if (!st?.isFile()) return text(404, 'no video');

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
