// Downloads a pinned file and checks it is exactly the expected one (size and
// SHA-256) before anything uses it. OBS and ffmpeg both come through here.
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export interface PinnedAsset {
  url: string;
  size: number;
  sha256: string;
}

export interface DownloadProgress {
  receivedBytes: number;
  totalBytes: number;
}

export interface DownloadOptions {
  /** Names the file in error messages, e.g. "OBS". */
  what: string;
  onProgress?: (p: DownloadProgress) => void;
  fetchImpl?: typeof fetch;
}

export class DownloadError extends Error {}

export async function downloadVerified(asset: PinnedAsset, file: string, opts: DownloadOptions): Promise<void> {
  const res = await (opts.fetchImpl ?? fetch)(asset.url);
  if (!res.ok || !res.body) throw new DownloadError(`${opts.what} download failed: HTTP ${res.status} for ${asset.url}`);
  const hash = createHash('sha256');
  let received = 0;
  let lastReport = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _enc, done) {
      hash.update(chunk);
      received += chunk.length;
      const t = Date.now();
      if (t - lastReport > 250) {
        lastReport = t;
        opts.onProgress?.({ receivedBytes: received, totalBytes: asset.size });
      }
      done(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream), meter, createWriteStream(file));
  opts.onProgress?.({ receivedBytes: received, totalBytes: asset.size });
  const digest = hash.digest('hex');
  if (received !== asset.size || digest !== asset.sha256) {
    throw new DownloadError(
      `${opts.what} download is corrupt or not the expected file (got ${received} bytes, sha256 ${digest}; expected ${asset.size}, ${asset.sha256}).`,
    );
  }
}
