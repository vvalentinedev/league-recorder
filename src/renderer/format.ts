// Pure formatting helpers for the renderer (unit-tested in test/renderer).
import type { MatchSummary } from '../gui/protocol.js';

/** 75 → "1:15", 3725 → "1:02:05". */
export function formatClock(totalSec: number | null | undefined): string {
  if (totalSec === null || totalSec === undefined || !Number.isFinite(totalSec)) return '–:––';
  const s = Math.max(0, Math.floor(totalSec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

/** "Today", "Yesterday", else "Sun, Dec 6", all in the system's regional format. */
export function formatDay(iso: string, now: Date = new Date(), locale?: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Unknown date';
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOf(now) - startOf(d)) / 86_400_000);
  if (days === 0 || days === 1) {
    const word = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(-days, 'day');
    return word.charAt(0).toLocaleUpperCase(locale) + word.slice(1);
  }
  return d.toLocaleDateString(locale, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  });
}

export function formatTime(iso: string, locale?: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
}

/** plural(1, 'marker') → "1 marker", plural(3, 'marker') → "3 markers". */
export function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

export type Tone = 'muted' | 'warn' | 'danger';

/** "Expires in 6 days" etc. Tone turns warn under a day and danger once expired. */
export function expiryLabel(expiresAt: string, now: Date = new Date()): { text: string; tone: Tone } {
  const ms = Date.parse(expiresAt) - now.getTime();
  if (!Number.isFinite(ms)) return { text: '', tone: 'muted' };
  if (ms <= 0) return { text: 'Expired', tone: 'danger' };
  const hours = ms / 3_600_000;
  if (hours < 1) return { text: 'Expires in < 1 hour', tone: 'warn' };
  if (hours < 24) {
    const h = Math.floor(hours);
    return { text: `Expires in ${h} hour${h === 1 ? '' : 's'}`, tone: 'warn' };
  }
  const d = Math.floor(hours / 24);
  return { text: `Expires in ${d} day${d === 1 ? '' : 's'}`, tone: 'muted' };
}

export type MarkerCategory = 'kill' | 'objective' | 'structure' | 'game' | 'manual' | 'other';

const MARKERS: Record<string, { label: string; category: MarkerCategory }> = {
  ChampionKill: { label: 'Kill', category: 'kill' },
  FirstBlood: { label: 'First blood', category: 'kill' },
  MultiKill: { label: 'Multikill', category: 'kill' },
  Ace: { label: 'Ace', category: 'kill' },
  DragonKill: { label: 'Dragon', category: 'objective' },
  HeraldKill: { label: 'Herald', category: 'objective' },
  BaronKill: { label: 'Baron', category: 'objective' },
  TurretKilled: { label: 'Turret', category: 'structure' },
  InhibKilled: { label: 'Inhibitor', category: 'structure' },
  GameStart: { label: 'Game start', category: 'game' },
  GameEnd: { label: 'Game end', category: 'game' },
  Manual: { label: 'Bookmark', category: 'manual' },
};

export function markerInfo(type: string): { label: string; category: MarkerCategory } {
  return MARKERS[type] ?? { label: type, category: 'other' };
}

/** Index of the last marker at or before `time`, or -1. Markers must be sorted by videoTimeSec. */
export function currentMarkerIndex(markers: readonly { videoTimeSec: number }[], time: number): number {
  let idx = -1;
  for (let i = 0; i < markers.length; i++) {
    if (markers[i]!.videoTimeSec <= time + 0.25) idx = i;
    else break;
  }
  return idx;
}

/** 75.34 → "1:15.3": clip edges need tenths of a second. */
export function formatClockPrecise(totalSec: number | null | undefined): string {
  if (totalSec === null || totalSec === undefined || !Number.isFinite(totalSec)) return '–:––.–';
  const tenths = Math.round(Math.max(0, totalSec) * 10);
  return `${formatClock(Math.floor(tenths / 10))}.${tenths % 10}`;
}

/** Most telling first; game start and end don't name a clip. */
const TITLE_ORDER = ['Ace', 'MultiKill', 'FirstBlood', 'BaronKill', 'DragonKill', 'HeraldKill', 'ChampionKill', 'InhibKilled', 'TurretKilled', 'Manual'];

/** A name for a clip from the markers inside it: "Multikill + 3× Kill", else "Clip at 23:14". */
export function suggestClipTitle(markers: readonly { type: string }[], startSec: number): string {
  const counts = new Map<string, number>();
  for (const m of markers) counts.set(m.type, (counts.get(m.type) ?? 0) + 1);
  const parts = TITLE_ORDER.filter((t) => counts.has(t))
    .slice(0, 2)
    .map((t) => {
      const n = counts.get(t)!;
      const { label } = markerInfo(t);
      return n > 1 ? `${n}× ${label}` : label;
    });
  return parts.length ? parts.join(' + ') : `Clip at ${formatClock(startSec)}`;
}

/** 1 -> "1st", 2 -> "2nd", 3 -> "3rd", 4 -> "4th"... */
export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
}

/** How a match ended, for a badge: Arena shows the placement, colored by whether the game counts it as a win. */
export function outcomeLabel(m: Pick<MatchSummary, 'result' | 'placement'>): { text: string; tone: 'win' | 'loss' | 'neutral' } | null {
  if (m.placement !== null) {
    return { text: ordinal(m.placement), tone: m.result === 'win' ? 'win' : m.result === 'loss' ? 'loss' : 'neutral' };
  }
  if (m.result === 'win') return { text: 'Victory', tone: 'win' };
  if (m.result === 'loss') return { text: 'Defeat', tone: 'loss' };
  if (m.result === 'remake') return { text: 'Remake', tone: 'neutral' };
  return null;
}

/**
 * The ids a click selects. A plain click selects one row, Ctrl (or Cmd) adds or
 * removes one, Shift selects the range from the last row clicked (in list order).
 */
export function nextSelection(
  order: readonly string[],
  current: readonly string[],
  anchor: string | null,
  id: string,
  mods: { ctrl: boolean; shift: boolean },
): { ids: string[]; anchor: string } {
  if (mods.shift && anchor !== null && order.includes(anchor)) {
    const [a, b] = [order.indexOf(anchor), order.indexOf(id)].sort((x, y) => x - y) as [number, number];
    const range = order.slice(a, b + 1);
    return { ids: mods.ctrl ? [...new Set([...current, ...range])] : range, anchor };
  }
  if (mods.ctrl) {
    return { ids: current.includes(id) ? current.filter((x) => x !== id) : [...current, id], anchor: id };
  }
  return { ids: [id], anchor: id };
}
