export interface LoLGameStats {
  gameTime: number;
  gameMode: string;
  mapName?: string;
}

export type MatchResult = 'win' | 'loss' | 'remake';

/**
 * What a session records about its game (meta.json "game"), so the library can
 * describe the match and key moments can be re-derived per mode later. Filled
 * in from the Live Client while recording, then from the game's log and the
 * League client's match history once the game is over.
 */
export interface GameInfo {
  /** e.g. CLASSIC (Summoner's Rift), ARAM, CHERRY (Arena). */
  gameMode?: string;
  mapName?: string;
  /** Riot ID of the player on this machine, once the game reports it. */
  activePlayer?: string;
  /** The active player's champion: key is Data Dragon's id (e.g. MonkeyKing), name its display name. */
  champion?: { key: string; name?: string };
  gameId?: number;
  queueId?: number;
  result?: MatchResult;
  /** Arena: final placement, 1 to 8. */
  placement?: number;
  /** live: the Live Client's GameEnd event; client: the League client's match history (final). */
  resultSource?: 'live' | 'client';
  /** The game's own log was searched for this session (found or not). */
  logChecked?: boolean;
}

export interface LoLEvent {
  EventID: number;
  EventName: string;
  EventTime: number;
  KillerName?: string;
  VictimName?: string;
  Assisters?: string[];
  [key: string]: unknown;
}

export interface GameEventData {
  Events: LoLEvent[];
}

export type HighlightType =
  | 'GameStart'
  | 'GameEnd'
  | 'ChampionKill'
  | 'MultiKill'
  | 'Ace'
  | 'FirstBlood'
  | 'TurretKilled'
  | 'InhibKilled'
  | 'DragonKill'
  | 'HeraldKill'
  | 'BaronKill'
  | 'Other';

export interface Marker {
  seq: number;
  gameTime: number;
  wallTime: string;
  type: HighlightType;
  summary: string;
}

const HIGHLIGHT_EVENTS = new Set<string>([
  'GameStart',
  'GameEnd',
  'ChampionKill',
  'MultiKill',
  'Ace',
  'FirstBlood',
  'TurretKilled',
  'InhibKilled',
  'DragonKill',
  'HeraldKill',
  'BaronKill',
]);

export function toHighlightType(eventName: string): HighlightType | null {
  if (HIGHLIGHT_EVENTS.has(eventName)) return eventName as HighlightType;
  return null;
}

export function summarizeEvent(e: LoLEvent): string {
  switch (e.EventName) {
    case 'GameStart':
      return 'Game started';
    case 'GameEnd':
      return `Game ended (${e['Result'] ?? ''})`.trim();
    case 'ChampionKill':
      return `${e.KillerName ?? '?'} killed ${e.VictimName ?? '?'}`;
    case 'FirstBlood':
      return `First Blood: ${e.KillerName ?? '?'} killed ${e.VictimName ?? '?'}`;
    case 'MultiKill':
      return `${e.KillerName ?? '?'} multikill x${e['KillStreak'] ?? '?'}`;
    case 'Ace':
      return `Ace (${e['AcingTeam'] ?? ''})`.trim();
    case 'TurretKilled':
      return `Turret destroyed: ${e['TurretKilled'] ?? ''}`;
    case 'InhibKilled':
      return `Inhib destroyed: ${e['InhibKilled'] ?? ''}`;
    case 'DragonKill':
      return `Dragon (${e['DragonType'] ?? 'Dragon'}) by ${e.KillerName ?? '?'}`;
    case 'HeraldKill':
      return `Herald by ${e.KillerName ?? '?'}`;
    case 'BaronKill':
      return `Baron by ${e.KillerName ?? '?'}`;
    default:
      return e.EventName;
  }
}
