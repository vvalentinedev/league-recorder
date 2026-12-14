// Timeline maths, kept pure for tests: the visible window (zoom and pan), the
// clip range being chosen, ruler ticks and marker navigation. Times in seconds.

export interface Span {
  start: number;
  end: number;
}

/** The most the timeline zooms in: this many seconds across. */
export const MIN_VIEW_SEC = 10;
/** Each zoom step halves (or doubles) the visible time. */
export const ZOOM_STEP = 2;
export const MIN_CLIP_SEC = 1;
/** A new clip covers this much before and after the playhead. */
export const DEFAULT_CLIP_HALF_SEC = 15;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function fullView(duration: number): Span {
  return { start: 0, end: Math.max(0, duration) };
}

export function isZoomed(view: Span, duration: number): boolean {
  return duration > 0 && view.end - view.start < duration - 1e-6;
}

/** Fit a window inside [0, duration], no narrower than MIN_VIEW_SEC, keeping its width when it can. */
export function clampView(view: Span, duration: number): Span {
  if (duration <= 0) return fullView(0);
  const span = clamp(view.end - view.start, Math.min(MIN_VIEW_SEC, duration), duration);
  const start = clamp(view.start, 0, duration - span);
  return { start, end: start + span };
}

/** Zoom by `factor` (>1 in, <1 out) keeping `anchor` at the same place on screen. */
export function zoomView(view: Span, duration: number, factor: number, anchor: number): Span {
  const span = view.end - view.start;
  const next = clamp(span / factor, Math.min(MIN_VIEW_SEC, duration), duration);
  const ratio = span > 0 ? clamp((anchor - view.start) / span, 0, 1) : 0.5;
  const start = anchor - ratio * next;
  return clampView({ start, end: start + next }, duration);
}

export function panView(view: Span, duration: number, deltaSec: number): Span {
  return clampView({ start: view.start + deltaSec, end: view.end + deltaSec }, duration);
}

export function centerView(view: Span, duration: number, t: number): Span {
  const half = (view.end - view.start) / 2;
  return clampView({ start: t - half, end: t + half }, duration);
}

/**
 * Keep the playhead in a zoomed view. Playing past the right edge turns the
 * page (the playhead lands near the left, so pages turn rarely); a jump to
 * anywhere else centres it.
 */
export function followView(view: Span, duration: number, t: number): Span {
  if (t >= view.start && t <= view.end) return view;
  const span = view.end - view.start;
  if (t > view.end && t - view.end < span) return clampView({ start: t - span * 0.1, end: t + span * 0.9 }, duration);
  return centerView(view, duration, t);
}

/** Where `t` sits in the view, 0..100 (may fall outside when t is off screen). */
export function pctOf(view: Span, t: number): number {
  const span = view.end - view.start;
  return span > 0 ? ((t - view.start) / span) * 100 : 0;
}

export function timeAt(view: Span, fraction: number): number {
  return view.start + clamp(fraction, 0, 1) * (view.end - view.start);
}

const TICK_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];

/** Evenly spaced ruler times inside the view: at most about `max` of them, on round values. */
export function rulerTicks(view: Span, max = 10): number[] {
  const span = view.end - view.start;
  if (span <= 0) return [];
  const step = TICK_STEPS.find((s) => span / s <= max) ?? TICK_STEPS[TICK_STEPS.length - 1]!;
  const out: number[] = [];
  for (let t = Math.ceil(view.start / step) * step; t <= view.end + 1e-6; t += step) out.push(t);
  return out;
}

// ---------- the clip range ----------

/** A clip around the playhead, inside the video. */
export function defaultClipRange(t: number, duration: number): Span {
  if (duration <= MIN_CLIP_SEC) return { start: 0, end: Math.max(0, duration) };
  let start = Math.max(0, t - DEFAULT_CLIP_HALF_SEC);
  let end = Math.min(duration, t + DEFAULT_CLIP_HALF_SEC);
  if (end - start < MIN_CLIP_SEC) {
    if (end >= duration) start = end - MIN_CLIP_SEC;
    else end = start + MIN_CLIP_SEC;
  }
  return { start, end };
}

export type RangeDrag = 'start' | 'end' | 'move';

/** The range after dragging a handle (or the whole range) by `dt` seconds from where the drag began. */
export function dragRange(orig: Span, kind: RangeDrag, dt: number, duration: number): Span {
  if (kind === 'start') return { start: clamp(orig.start + dt, 0, orig.end - MIN_CLIP_SEC), end: orig.end };
  if (kind === 'end') return { start: orig.start, end: clamp(orig.end + dt, orig.start + MIN_CLIP_SEC, duration) };
  const len = orig.end - orig.start;
  const start = clamp(orig.start + dt, 0, Math.max(0, duration - len));
  return { start, end: start + len };
}

/** Move the start to `t`; the end follows if it would come before. */
export function setRangeStart(range: Span, t: number, duration: number): Span {
  const start = clamp(t, 0, Math.max(0, duration - MIN_CLIP_SEC));
  return { start, end: Math.max(range.end, start + MIN_CLIP_SEC) };
}

/** Move the end to `t`; the start follows if it would come after. */
export function setRangeEnd(range: Span, t: number, duration: number): Span {
  const end = clamp(t, Math.min(MIN_CLIP_SEC, duration), duration);
  return { start: Math.min(range.start, end - MIN_CLIP_SEC), end };
}

// ---------- markers ----------

/**
 * Where the next / previous marker shortcut goes. Jumps land `leadIn` seconds
 * before a marker, so the one just jumped to doesn't count as "next" again.
 * Markers must be sorted by videoTimeSec. Null when there's none that way.
 */
export function nextMarkerTime(markers: readonly { videoTimeSec: number }[], t: number, leadIn: number): number | null {
  const m = markers.find((x) => x.videoTimeSec - leadIn > t + 0.5);
  return m ? Math.max(0, m.videoTimeSec - leadIn) : null;
}

export function prevMarkerTime(markers: readonly { videoTimeSec: number }[], t: number, leadIn: number): number | null {
  for (let i = markers.length - 1; i >= 0; i--) {
    const target = Math.max(0, markers[i]!.videoTimeSec - leadIn);
    if (target < t - 0.5) return target;
  }
  return null;
}

/** The markers inside a range (edges included). */
export function markersIn<T extends { videoTimeSec: number }>(markers: readonly T[], range: Span): T[] {
  return markers.filter((m) => m.videoTimeSec >= range.start && m.videoTimeSec <= range.end);
}
