// HTTP Range header parsing for the media protocol (single ranges only,
// which is all <video> asks for).

export interface ByteRange {
  start: number;
  /** Inclusive. */
  end: number;
}

/**
 * Returns null when there is no usable Range header (serve the whole file),
 * 'unsatisfiable' when it asks for bytes outside the file (respond 416),
 * or the inclusive byte range to serve.
 */
export function parseRange(header: string | null | undefined, size: number): ByteRange | 'unsatisfiable' | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.split(',')[0]!.trim());
  if (!m) return null;
  const [, a, b] = m;
  if (!a && !b) return null;
  if (size <= 0) return 'unsatisfiable';
  let start: number;
  let end: number;
  if (!a) {
    // Suffix range: the last N bytes.
    const n = Number(b);
    if (n === 0) return 'unsatisfiable';
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(a);
    end = b ? Math.min(Number(b), size - 1) : size - 1;
  }
  if (start >= size || start > end) return 'unsatisfiable';
  return { start, end };
}
