// What a recording's match was: mode, outcome and champion. Pure (no I/O) so
// it can be unit-tested; the files and the League client are read elsewhere.
import type { GameInfo, LoLEvent, MatchResult } from './types.js';

/** Queue ids the League client reports (match history queueId), by name. */
const QUEUE_NAMES: Record<number, string> = {
  0: 'Custom',
  400: 'Normal Draft',
  420: 'Ranked Solo/Duo',
  430: 'Normal Blind',
  440: 'Ranked Flex',
  450: 'ARAM',
  480: 'Swiftplay',
  490: 'Quickplay',
  700: 'Clash',
  720: 'ARAM Clash',
  830: 'Co-op vs AI',
  840: 'Co-op vs AI',
  850: 'Co-op vs AI',
  870: 'Co-op vs AI',
  880: 'Co-op vs AI',
  890: 'Co-op vs AI',
  900: 'ARURF',
  1020: 'One for All',
  1300: 'Nexus Blitz',
  1400: 'Ultimate Spellbook',
  1700: 'Arena',
  1710: 'Arena',
  1740: 'Arena',
  1750: 'Arena',
  1900: 'URF',
  2400: 'ARAM: Mayhem',
  3140: 'Practice Tool',
};

/** Live Client gameMode values, for when the queue isn't known. */
const MODE_NAMES: Record<string, string> = {
  CLASSIC: "Summoner's Rift",
  ARAM: 'ARAM',
  KIWI: 'ARAM: Mayhem',
  CHERRY: 'Arena',
  URF: 'URF',
  ARURF: 'ARURF',
  ONEFORALL: 'One for All',
  NEXUSBLITZ: 'Nexus Blitz',
  ULTBOOK: 'Ultimate Spellbook',
  PRACTICETOOL: 'Practice Tool',
  TUTORIAL: 'Tutorial',
  STRAWBERRY: 'Swarm',
};

/** A short name for the match's mode: the queue when known ("Ranked Solo/Duo"), else the map's mode ("ARAM"). */
export function modeLabel(game: Pick<GameInfo, 'queueId' | 'gameMode'>): string | null {
  if (typeof game.queueId === 'number' && QUEUE_NAMES[game.queueId]) return QUEUE_NAMES[game.queueId]!;
  if (!game.gameMode) return null;
  return MODE_NAMES[game.gameMode] ?? game.gameMode.charAt(0) + game.gameMode.slice(1).toLowerCase();
}

const CHAMPION_KEY = /^[A-Za-z0-9]{1,40}$/;

export function isChampionKey(v: unknown): v is string {
  return typeof v === 'string' && CHAMPION_KEY.test(v);
}

/** "game_character_displayname_MonkeyKing" (Live Client rawChampionName) -> "MonkeyKing". */
export function championKeyFromRaw(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const key = raw.slice(raw.lastIndexOf('_') + 1);
  return isChampionKey(key) ? key : null;
}

// A game ended by remake is over before this: no surrender or nexus falls this early.
const REMAKE_BEFORE_SEC = 240;

/** Modes with nothing to win: no outcome is shown for them. */
const UNSCORED_MODES = new Set(['PRACTICETOOL', 'TUTORIAL']);

/** The outcome the Live Client's GameEnd event gives (Arena's placement isn't in it). */
export function resultFromGameEnd(e: LoLEvent, gameMode: string | undefined): MatchResult | null {
  if (e.EventName !== 'GameEnd') return null;
  if (gameMode && UNSCORED_MODES.has(gameMode)) return null;
  if (gameMode !== 'CHERRY' && typeof e.EventTime === 'number' && e.EventTime < REMAKE_BEFORE_SEC) return 'remake';
  if (e['Result'] === 'Win') return 'win';
  if (e['Result'] === 'Lose') return 'loss';
  return null;
}

/** What the game's own log (r3dlog) says about the local player's game. */
export interface GameLogInfo {
  gameId: number | null;
  championKey: string | null;
}

export function parseGameLog(text: string): GameLogInfo {
  const id = /GameStartData::GameID=(\d+)/.exec(text) ?? /-GameID=(\d+)/.exec(text);
  const champ = /\*\*LOCAL\*\* - Champion\(([A-Za-z0-9]+)\)/.exec(text);
  return {
    gameId: id ? Number(id[1]) : null,
    championKey: champ && isChampionKey(champ[1]) ? champ[1]! : null,
  };
}

/** GameLogs folders are named for the local time the game started: 2026-12-14T00-12-02. */
export function gameLogFolderTime(name: string): number | null {
  const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d)-(\d\d)-(\d\d)$/.exec(name);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number) as [number, number, number, number, number, number];
  const t = new Date(y, mo - 1, d, h, mi, s).getTime();
  return Number.isFinite(t) ? t : null;
}

// The game starts (and its log folder appears) before the Live Client answers
// and recording starts: loading screens take up to a few minutes.
const LOG_BEFORE_START_MS = 10 * 60_000;
const LOG_AFTER_START_MS = 60_000;

/** The GameLogs folder of the game a recording started at, or null. */
export function pickGameLogFolder(folders: readonly string[], startedAtMs: number): string | null {
  let best: { name: string; gap: number } | null = null;
  for (const name of folders) {
    const t = gameLogFolderTime(name);
    if (t === null || t < startedAtMs - LOG_BEFORE_START_MS || t > startedAtMs + LOG_AFTER_START_MS) continue;
    const gap = Math.abs(startedAtMs - t);
    if (!best || gap < best.gap) best = { name, gap };
  }
  return best?.name ?? null;
}

/** One game from the League client's match history, as far as the library needs it. */
export interface ClientMatch {
  gameId: number;
  queueId: number | null;
  gameMode: string | null;
  championId: number | null;
  result: MatchResult | null;
  placement: number | null;
}

const rec = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * Finds a game in /lol-match-history/v1/products/lol/current-summoner/matches.
 * That list only holds the current player, so participants[0] is them.
 */
export function findClientMatch(history: unknown, gameId: number): ClientMatch | null {
  const games = rec(rec(history)?.games)?.games;
  if (!Array.isArray(games)) return null;
  const g = games.map(rec).find((x) => x && x.gameId === gameId);
  if (!g) return null;
  const p = Array.isArray(g.participants) ? rec(g.participants[0]) : null;
  const stats = rec(p?.stats);
  const gameMode = typeof g.gameMode === 'string' ? g.gameMode : null;
  // Practice Tool, and games aborted for too few players, report win: false.
  const scored = !(gameMode && UNSCORED_MODES.has(gameMode)) && !String(g.endOfGameResult ?? '').startsWith('Abort');
  let result: MatchResult | null = null;
  if (!scored) result = null;
  else if (stats?.gameEndedInEarlySurrender === true) result = 'remake';
  else if (stats?.win === true) result = 'win';
  else if (stats?.win === false) result = 'loss';
  const place = num(stats?.subteamPlacement) ?? num(stats?.placement);
  return {
    gameId,
    queueId: num(g.queueId),
    gameMode,
    championId: num(p?.championId),
    result,
    placement: gameMode === 'CHERRY' && place !== null && place >= 1 && place <= 8 ? place : null,
  };
}
