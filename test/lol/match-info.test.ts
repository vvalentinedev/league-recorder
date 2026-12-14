import { describe, expect, it } from 'vitest';
import {
  championKeyFromRaw,
  findClientMatch,
  gameLogFolderTime,
  modeLabel,
  parseGameLog,
  pickGameLogFolder,
  resultFromGameEnd,
} from '../../src/lol/match-info.js';
import { parseLockfile } from '../../src/lol/lcu.js';

describe('modeLabel', () => {
  it('names the queue when known, else the game mode', () => {
    expect(modeLabel({ queueId: 420, gameMode: 'CLASSIC' })).toBe('Ranked Solo/Duo');
    expect(modeLabel({ queueId: 440 })).toBe('Ranked Flex');
    expect(modeLabel({ gameMode: 'CLASSIC' })).toBe("Summoner's Rift");
    expect(modeLabel({ gameMode: 'ARAM' })).toBe('ARAM');
    expect(modeLabel({ gameMode: 'CHERRY' })).toBe('Arena');
    // As the League client reports them (December 2026).
    expect(modeLabel({ queueId: 2400, gameMode: 'KIWI' })).toBe('ARAM: Mayhem');
    expect(modeLabel({ gameMode: 'KIWI' })).toBe('ARAM: Mayhem');
    expect(modeLabel({ queueId: 1750, gameMode: 'CHERRY' })).toBe('Arena');
    expect(modeLabel({ queueId: 3140, gameMode: 'PRACTICETOOL' })).toBe('Practice Tool');
    expect(modeLabel({ queueId: 99999, gameMode: 'NEWMODE' })).toBe('Newmode');
    expect(modeLabel({})).toBeNull();
  });
});

describe('champion keys', () => {
  it('reads the Data Dragon key from the Live Client raw name', () => {
    expect(championKeyFromRaw('game_character_displayname_MonkeyKing')).toBe('MonkeyKing');
    expect(championKeyFromRaw('game_character_displayname_KogMaw')).toBe('KogMaw');
    expect(championKeyFromRaw('game_character_displayname_../x')).toBeNull();
    expect(championKeyFromRaw(undefined)).toBeNull();
  });
});

describe('resultFromGameEnd', () => {
  const end = (Result: string, EventTime = 1500) => ({ EventID: 9, EventName: 'GameEnd', EventTime, Result });
  it('reads Win and Lose', () => {
    expect(resultFromGameEnd(end('Win'), 'ARAM')).toBe('win');
    expect(resultFromGameEnd(end('Lose'), 'CLASSIC')).toBe('loss');
  });
  it('calls a game over in under 4 minutes a remake, except in Arena', () => {
    expect(resultFromGameEnd(end('Lose', 190), 'CLASSIC')).toBe('remake');
    expect(resultFromGameEnd(end('Win', 190), 'CHERRY')).toBe('win');
  });
  it('gives Practice Tool no outcome', () => {
    expect(resultFromGameEnd(end('Lose', 30), 'PRACTICETOOL')).toBeNull();
  });
  it('ignores other events', () => {
    expect(resultFromGameEnd({ EventID: 1, EventName: 'ChampionKill', EventTime: 5 }, 'ARAM')).toBeNull();
  });
});

describe('game logs', () => {
  // Lines as the game writes them (names changed).
  const log = [
    '000000.213| ALWAYS|   CFG| Command Line:  "1.2.3.4 7311 abc== 4075907" "-Product=LoL" "-PlayerID=4075907" "-GameID=1769349557"',
    '000001.217| ALWAYS| GameStartData::GameID=1769349557',
    "000001.529| ALWAYS|  ROST| CONNECTION READY | TeamOrder 3) 'Someone#EUW' - Champion(Udyr) SkinID(3) TeamBuilderRole(NONE)",
    "000001.529| ALWAYS|  ROST| CONNECTION READY | TeamOrder 4) 'Me#1234' **LOCAL** - Champion(MissFortune) SkinID(0) TeamBuilderRole(NONE)",
  ].join('\n');

  it('finds the game id and the local player\'s champion', () => {
    expect(parseGameLog(log)).toEqual({ gameId: 1769349557, championKey: 'MissFortune' });
    expect(parseGameLog('nothing here')).toEqual({ gameId: null, championKey: null });
  });

  it('matches a recording to the log folder of the game it started in', () => {
    const start = gameLogFolderTime('2026-12-14T00-12-02')!;
    const folders = ['2026-12-13T22-28-08', '2026-12-14T00-12-02', 'UX Helper', '2026-12-14T01-30-00'];
    expect(pickGameLogFolder(folders, start + 9_000)).toBe('2026-12-14T00-12-02'); // recording starts 9 s later
    expect(pickGameLogFolder(folders, start + 3 * 60_000)).toBe('2026-12-14T00-12-02'); // long loading screen
    expect(pickGameLogFolder(folders, start - 30 * 60_000)).toBeNull(); // no game near
  });
});

describe('findClientMatch', () => {
  const history = (game: Record<string, unknown>) => ({ games: { games: [{ gameId: 1, queueId: 450 }, game] } });
  it('reads queue, outcome and champion', () => {
    expect(
      findClientMatch(
        history({ gameId: 7, queueId: 420, gameMode: 'CLASSIC', participants: [{ championId: 21, stats: { win: true } }] }),
        7,
      ),
    ).toEqual({ gameId: 7, queueId: 420, gameMode: 'CLASSIC', championId: 21, result: 'win', placement: null });
  });
  it('reports a remake rather than a loss', () => {
    const m = findClientMatch(
      history({ gameId: 7, gameMode: 'ARAM', participants: [{ stats: { win: false, gameEndedInEarlySurrender: true } }] }),
      7,
    );
    expect(m?.result).toBe('remake');
  });
  it('reads the Arena placement', () => {
    const m = findClientMatch(
      history({ gameId: 7, gameMode: 'CHERRY', queueId: 1750, participants: [{ stats: { win: false, subteamPlacement: 4 } }] }),
      7,
    );
    expect(m).toMatchObject({ result: 'loss', placement: 4 });
  });
  it('gives practice and aborted games no outcome (the client says win: false)', () => {
    const practice = history({ gameId: 7, gameMode: 'PRACTICETOOL', queueId: 3140, participants: [{ stats: { win: false } }] });
    expect(findClientMatch(practice, 7)?.result).toBeNull();
    const aborted = history({ gameId: 7, gameMode: 'KIWI', endOfGameResult: 'Abort_TooFewPlayers', participants: [{ stats: { win: false } }] });
    expect(findClientMatch(aborted, 7)?.result).toBeNull();
  });
  it('is null for a game not in the history, or a malformed answer', () => {
    expect(findClientMatch(history({ gameId: 8 }), 7)).toBeNull();
    expect(findClientMatch({ errorCode: 'RPC_ERROR' }, 7)).toBeNull();
    expect(findClientMatch(null, 7)).toBeNull();
  });
});

describe('parseLockfile', () => {
  it('reads the port and password', () => {
    expect(parseLockfile('LeagueClient:1234:54321:s3cr3t:https')).toEqual({ port: 54321, password: 's3cr3t' });
    expect(parseLockfile('')).toBeNull();
    expect(parseLockfile('LeagueClient:1:notaport:x:https')).toBeNull();
  });
});
