import { describe, expect, it } from 'vitest';
import {
  currentMarkerIndex,
  nextSelection,
  ordinal,
  outcomeLabel,
  expiryLabel,
  formatBytes,
  formatClock,
  formatClockPrecise,
  formatDay,
  markerInfo,
  plural,
  suggestClipTitle,
} from '../../src/renderer/format.js';

describe('formatClock', () => {
  it.each([
    [0, '0:00'],
    [75, '1:15'],
    [599.9, '9:59'],
    [3725, '1:02:05'],
    [null, '–:––'],
    [NaN, '–:––'],
  ])('%s → %s', (input, out) => {
    expect(formatClock(input)).toBe(out);
  });
});

describe('formatBytes', () => {
  it('picks a readable unit', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(30_653_655)).toBe('29.2 MB');
    expect(formatBytes(1.5 * 1024 ** 3)).toBe('1.5 GB');
    expect(formatBytes(null)).toBe('—');
  });
});

describe('formatDay', () => {
  const now = new Date(2026, 11, 9, 15, 0);
  it('says Today / Yesterday for recent days', () => {
    expect(formatDay(new Date(2026, 11, 9, 1, 0).toISOString(), now, 'en-US')).toBe('Today');
    expect(formatDay(new Date(2026, 11, 8, 23, 0).toISOString(), now, 'en-US')).toBe('Yesterday');
    expect(formatDay(new Date(2026, 11, 8, 23, 0).toISOString(), now, 'es-MX')).toBe('Ayer');
    expect(formatDay(new Date(2026, 11, 6, 12, 0).toISOString(), now, 'en-US')).toBe('Sun, Dec 6');
    expect(formatDay(new Date(2025, 11, 6, 12, 0).toISOString(), now, 'en-US')).toBe('Sat, Dec 6, 2025');
  });

  it('pluralizes', () => {
    expect(plural(1, 'marker')).toBe('1 marker');
    expect(plural(0, 'marker')).toBe('0 markers');
  });
  it('handles bad input', () => {
    expect(formatDay('nope', now)).toBe('Unknown date');
  });
});

describe('expiryLabel', () => {
  const now = new Date('2026-12-09T12:00:00Z');
  it.each([
    ['2026-12-15T13:00:00Z', 'Expires in 6 days', 'muted'],
    ['2026-12-10T13:00:00Z', 'Expires in 1 day', 'muted'],
    ['2026-12-09T17:30:00Z', 'Expires in 5 hours', 'warn'],
    ['2026-12-09T12:20:00Z', 'Expires in < 1 hour', 'warn'],
    ['2026-12-09T11:00:00Z', 'Expired', 'danger'],
  ])('%s → %s', (at, text, tone) => {
    expect(expiryLabel(at, now)).toEqual({ text, tone });
  });
});

describe('markers', () => {
  it('labels known types and passes unknown ones through', () => {
    expect(markerInfo('BaronKill')).toEqual({ label: 'Baron', category: 'objective' });
    expect(markerInfo('Weird')).toEqual({ label: 'Weird', category: 'other' });
  });

  it('finds the marker at the playhead', () => {
    const ms = [{ videoTimeSec: 10 }, { videoTimeSec: 20 }, { videoTimeSec: 30 }];
    expect(currentMarkerIndex(ms, 5)).toBe(-1);
    expect(currentMarkerIndex(ms, 19.9)).toBe(1);
    expect(currentMarkerIndex(ms, 25)).toBe(1);
    expect(currentMarkerIndex(ms, 100)).toBe(2);
  });
});

describe('formatClockPrecise', () => {
  it('shows tenths of a second', () => {
    expect(formatClockPrecise(75.34)).toBe('1:15.3');
    expect(formatClockPrecise(59.96)).toBe('1:00.0');
    expect(formatClockPrecise(3725)).toBe('1:02:05.0');
    expect(formatClockPrecise(null)).toBe('–:––.–');
  });
});

describe('suggestClipTitle', () => {
  const m = (type: string) => ({ type });
  it('names a clip after its two most telling events', () => {
    expect(suggestClipTitle([m('ChampionKill'), m('BaronKill'), m('ChampionKill'), m('MultiKill')], 0)).toBe('Multikill + Baron');
    expect(suggestClipTitle([m('ChampionKill'), m('ChampionKill'), m('TurretKilled')], 0)).toBe('2× Kill + Turret');
  });
  it('falls back to where the clip starts', () => {
    expect(suggestClipTitle([m('GameStart')], 1394)).toBe('Clip at 23:14');
    expect(suggestClipTitle([], 5)).toBe('Clip at 0:05');
  });
});

describe('match outcome', () => {
  it('labels results and Arena placements', () => {
    expect(outcomeLabel({ result: 'win', placement: null })).toEqual({ text: 'Victory', tone: 'win' });
    expect(outcomeLabel({ result: 'loss', placement: null })).toEqual({ text: 'Defeat', tone: 'loss' });
    expect(outcomeLabel({ result: 'remake', placement: null })).toEqual({ text: 'Remake', tone: 'neutral' });
    // Arena: the game decides what counts as a win (top 3 of 6 teams, as of this writing).
    expect(outcomeLabel({ result: 'win', placement: 3 })).toEqual({ text: '3rd', tone: 'win' });
    expect(outcomeLabel({ result: 'loss', placement: 4 })).toEqual({ text: '4th', tone: 'loss' });
    expect(outcomeLabel({ result: null, placement: 2 })).toEqual({ text: '2nd', tone: 'neutral' });
    expect(outcomeLabel({ result: null, placement: null })).toBeNull();
    expect([1, 2, 3, 4, 11, 12, 13, 21].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st']);
  });
});

describe('nextSelection', () => {
  const order = ['a', 'b', 'c', 'd', 'e'];
  const none = { ctrl: false, shift: false };
  it('selects one row on a plain click', () => {
    expect(nextSelection(order, ['a', 'c'], 'a', 'd', none)).toEqual({ ids: ['d'], anchor: 'd' });
  });
  it('adds and removes rows with Ctrl', () => {
    expect(nextSelection(order, ['a'], 'a', 'c', { ctrl: true, shift: false })).toEqual({ ids: ['a', 'c'], anchor: 'c' });
    expect(nextSelection(order, ['a', 'c'], 'c', 'a', { ctrl: true, shift: false })).toEqual({ ids: ['c'], anchor: 'a' });
  });
  it('selects a range with Shift, either way, from the anchor', () => {
    expect(nextSelection(order, ['b'], 'b', 'd', { ctrl: false, shift: true })).toEqual({ ids: ['b', 'c', 'd'], anchor: 'b' });
    expect(nextSelection(order, ['d'], 'd', 'b', { ctrl: false, shift: true })).toEqual({ ids: ['b', 'c', 'd'], anchor: 'd' });
    expect(nextSelection(order, ['a'], 'd', 'e', { ctrl: true, shift: true }).ids.sort()).toEqual(['a', 'd', 'e']);
  });
});
