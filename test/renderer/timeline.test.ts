import { describe, expect, it } from 'vitest';
import {
  MIN_CLIP_SEC,
  MIN_VIEW_SEC,
  clampView,
  defaultClipRange,
  dragRange,
  followView,
  fullView,
  isZoomed,
  markersIn,
  nextMarkerTime,
  panView,
  pctOf,
  prevMarkerTime,
  rulerTicks,
  setRangeEnd,
  setRangeStart,
  timeAt,
  zoomView,
} from '../../src/renderer/timeline.js';

const D = 2400; // a 40-minute match

describe('timeline view', () => {
  it('starts on the whole video', () => {
    expect(fullView(D)).toEqual({ start: 0, end: D });
    expect(isZoomed(fullView(D), D)).toBe(false);
  });

  it('zooms in around an anchor, keeping it at the same place on screen', () => {
    const v = zoomView(fullView(D), D, 2, 600); // anchor at 25%
    expect(v.end - v.start).toBe(1200);
    expect(pctOf(v, 600)).toBeCloseTo(25);
    expect(isZoomed(v, D)).toBe(true);
  });

  it('never zooms past the minimum width or out past the whole video', () => {
    let v = fullView(D);
    for (let i = 0; i < 20; i++) v = zoomView(v, D, 2, 1000);
    expect(v.end - v.start).toBe(MIN_VIEW_SEC);
    for (let i = 0; i < 20; i++) v = zoomView(v, D, 0.5, 1000);
    expect(v).toEqual(fullView(D));
  });

  it('keeps a short video whole', () => {
    expect(zoomView(fullView(6), 6, 2, 3)).toEqual({ start: 0, end: 6 });
  });

  it('pans inside the video without changing the width', () => {
    const v = { start: 100, end: 200 };
    expect(panView(v, D, 50)).toEqual({ start: 150, end: 250 });
    expect(panView(v, D, -500)).toEqual({ start: 0, end: 100 });
    expect(panView(v, D, 5000)).toEqual({ start: D - 100, end: D });
  });

  it('clamps a view that falls off either end', () => {
    expect(clampView({ start: -20, end: 80 }, D)).toEqual({ start: 0, end: 100 });
    expect(clampView({ start: D - 10, end: D + 90 }, D)).toEqual({ start: D - 100, end: D });
  });

  it('turns the page when playback runs past the right edge, and centres a jump', () => {
    const v = { start: 100, end: 200 };
    expect(followView(v, D, 150)).toBe(v);
    expect(followView(v, D, 201)).toEqual({ start: 191, end: 291 });
    expect(followView(v, D, 1000)).toEqual({ start: 950, end: 1050 });
    expect(followView(v, D, 20)).toEqual({ start: 0, end: 100 });
  });

  it('maps between screen fractions and times', () => {
    const v = { start: 100, end: 300 };
    expect(timeAt(v, 0.5)).toBe(200);
    expect(timeAt(v, 2)).toBe(300);
    expect(pctOf(v, 150)).toBe(25);
  });

  it('puts ruler ticks on round times', () => {
    expect(rulerTicks({ start: 0, end: D })).toEqual([0, 300, 600, 900, 1200, 1500, 1800, 2100, 2400]);
    expect(rulerTicks({ start: 12, end: 40 })).toEqual([15, 20, 25, 30, 35, 40]);
  });
});

describe('clip range', () => {
  it('covers 15 s either side of the playhead, inside the video', () => {
    expect(defaultClipRange(600, D)).toEqual({ start: 585, end: 615 });
    expect(defaultClipRange(5, D)).toEqual({ start: 0, end: 20 });
    expect(defaultClipRange(D, D)).toEqual({ start: D - 15, end: D });
  });

  it('drags each handle without crossing the other', () => {
    const r = { start: 100, end: 130 };
    expect(dragRange(r, 'start', -10, D)).toEqual({ start: 90, end: 130 });
    expect(dragRange(r, 'start', 100, D)).toEqual({ start: 130 - MIN_CLIP_SEC, end: 130 });
    expect(dragRange(r, 'end', -100, D)).toEqual({ start: 100, end: 100 + MIN_CLIP_SEC });
    expect(dragRange(r, 'end', 5000, D)).toEqual({ start: 100, end: D });
  });

  it('moves the whole range, stopping at the ends', () => {
    const r = { start: 100, end: 130 };
    expect(dragRange(r, 'move', 20, D)).toEqual({ start: 120, end: 150 });
    expect(dragRange(r, 'move', -500, D)).toEqual({ start: 0, end: 30 });
    expect(dragRange(r, 'move', 5000, D)).toEqual({ start: D - 30, end: D });
  });

  it('sets the start or end at the playhead, pushing the other edge if needed', () => {
    const r = { start: 100, end: 130 };
    expect(setRangeStart(r, 90, D)).toEqual({ start: 90, end: 130 });
    expect(setRangeStart(r, 200, D)).toEqual({ start: 200, end: 201 });
    expect(setRangeEnd(r, 160, D)).toEqual({ start: 100, end: 160 });
    expect(setRangeEnd(r, 50, D)).toEqual({ start: 49, end: 50 });
  });

  it('finds the markers inside a range', () => {
    const ms = [{ videoTimeSec: 10 }, { videoTimeSec: 20 }, { videoTimeSec: 30 }];
    expect(markersIn(ms, { start: 15, end: 30 })).toEqual([{ videoTimeSec: 20 }, { videoTimeSec: 30 }]);
  });
});

describe('marker navigation', () => {
  const ms = [{ videoTimeSec: 60 }, { videoTimeSec: 120 }, { videoTimeSec: 300 }];

  it('jumps to the lead-in before the next marker, skipping the one just jumped to', () => {
    expect(nextMarkerTime(ms, 0, 3)).toBe(57);
    expect(nextMarkerTime(ms, 57, 3)).toBe(117);
    expect(nextMarkerTime(ms, 297, 3)).toBeNull();
  });

  it('jumps back to the previous marker', () => {
    expect(prevMarkerTime(ms, 117, 3)).toBe(57);
    expect(prevMarkerTime(ms, 200, 3)).toBe(117);
    expect(prevMarkerTime(ms, 57, 3)).toBeNull();
  });
});
