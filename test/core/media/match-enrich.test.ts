import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listSessions } from '../../../src/core/media/library.js';
import { enrichSessions, type EnrichDeps } from '../../../src/core/media/match-enrich.js';
import type { ChampionAssets } from '../../../src/lol/ddragon.js';

let root: string;
let recordings: string;
let logs: string;
let icons: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'lr-enrich-'));
  recordings = join(root, 'recordings');
  logs = join(root, 'GameLogs');
  icons = join(root, 'icons');
  await mkdir(recordings, { recursive: true });
  await mkdir(logs, { recursive: true });
  await mkdir(icons, { recursive: true });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const pad = (n: number) => String(n).padStart(2, '0');
/** GameLogs folder name for a local time, as the game names them. */
const folderName = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;

async function addSession(id: string, meta: Record<string, unknown>) {
  await mkdir(join(recordings, id), { recursive: true });
  await writeFile(join(recordings, id, 'meta.json'), JSON.stringify({ id, ...meta }));
}

async function addGameLog(start: Date, gameId: number, champion: string) {
  const name = folderName(start);
  await mkdir(join(logs, name), { recursive: true });
  await writeFile(
    join(logs, name, `${name}_r3dlog.txt`),
    `000001.217| ALWAYS| GameStartData::GameID=${gameId}\n` +
      `000001.529| ALWAYS|  ROST| CONNECTION READY | TeamOrder 4) 'Me#1234' **LOCAL** - Champion(${champion}) SkinID(0)\n`,
  );
}

function deps(history: unknown, calls = { history: 0 }): EnrichDeps {
  const champions = {
    iconPath: (key: string) => join(icons, `${key}.png`),
    nameOf: async (key: string) => ({ MissFortune: 'Miss Fortune', KogMaw: "Kog'Maw" })[key] ?? null,
    keyOfId: async (id: number) => (id === 96 ? 'KogMaw' : null),
    ensureIcon: async (key: string) => {
      await writeFile(join(icons, `${key}.png`), 'png');
      return true;
    },
  } as unknown as ChampionAssets;
  return {
    gameLogsDir: async () => logs,
    matchHistory: async () => {
      calls.history += 1;
      return history;
    },
    champions,
  };
}

const meta = async (id: string) => JSON.parse(await readFile(join(recordings, id, 'meta.json'), 'utf8')) as Record<string, unknown>;

describe('enrichSessions', () => {
  it('completes an old recording from its game log and the client match history', async () => {
    const start = new Date(Date.now() - 3600_000);
    start.setMilliseconds(0);
    await addGameLog(start, 555, 'MissFortune');
    await addSession('old', {
      startedAt: new Date(start.getTime() + 9000).toISOString(),
      endedAt: new Date(start.getTime() + 1500_000).toISOString(),
      title: 'Mine',
    });
    const history = {
      games: { games: [{ gameId: 555, queueId: 420, gameMode: 'CLASSIC', participants: [{ championId: 21, stats: { win: true } }] }] },
    };

    expect(await enrichSessions({ recordingsDir: recordings, maxAgeHours: 48 }, deps(history))).toEqual(['old']);
    expect(await meta('old')).toMatchObject({
      title: 'Mine',
      game: {
        gameId: 555,
        champion: { key: 'MissFortune', name: 'Miss Fortune' },
        queueId: 420,
        result: 'win',
        resultSource: 'client',
        logChecked: true,
      },
    });

    const [s] = await listSessions({ recordingsDir: recordings, maxAgeHours: 48, championIcon: (k) => join(icons, `${k}.png`) });
    expect(s!.match).toEqual({
      mode: 'Ranked Solo/Duo',
      result: 'win',
      placement: null,
      champion: { key: 'MissFortune', name: 'Miss Fortune', iconUrl: 'lr-media://champion/MissFortune/icon' },
    });
  });

  it('keeps the live result when the client is closed, and asks again on a later run', async () => {
    const calls = { history: 0 };
    await addSession('live', {
      startedAt: new Date().toISOString(),
      endedAt: new Date().toISOString(),
      game: { gameMode: 'ARAM', gameId: 9, champion: { key: 'KogMaw', name: "Kog'Maw" }, result: 'loss', resultSource: 'live', logChecked: true },
    });
    await enrichSessions({ recordingsDir: recordings, maxAgeHours: 48 }, deps(null, calls));
    expect((await meta('live')).game).toMatchObject({ result: 'loss', resultSource: 'live' });

    const history = { games: { games: [{ gameId: 9, queueId: 450, gameMode: 'ARAM', participants: [{ stats: { win: false, gameEndedInEarlySurrender: true } }] }] } };
    expect(await enrichSessions({ recordingsDir: recordings, maxAgeHours: 48 }, deps(history, calls))).toEqual(['live']);
    expect((await meta('live')).game).toMatchObject({ result: 'remake', resultSource: 'client', queueId: 450 });
    expect(calls.history).toBe(2);

    // Final now: no more lookups.
    await enrichSessions({ recordingsDir: recordings, maxAgeHours: 48 }, deps(history, calls));
    expect(calls.history).toBe(2);
  });

  it('leaves the recording being made alone, and a session with no log as it is', async () => {
    await addSession('active', { startedAt: new Date().toISOString() });
    await addSession('nolog', { startedAt: '2020-01-01T00:00:00.000Z', endedAt: '2020-01-01T00:30:00.000Z' });
    const changed = await enrichSessions({ recordingsDir: recordings, maxAgeHours: 48, activeId: 'active' }, deps(null));
    expect(changed).toEqual(['nolog']); // only marked as searched
    expect((await meta('active')).game).toBeUndefined();
    expect((await meta('nolog')).game).toEqual({ logChecked: true });
    const [, s] = await listSessions({ recordingsDir: recordings, maxAgeHours: 48 });
    expect(s!.match).toEqual({ mode: null, result: null, placement: null, champion: null });
  });
});
