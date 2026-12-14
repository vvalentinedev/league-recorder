import { afterEach, describe, expect, it, vi } from 'vitest';
import { LoLEventsNotReadyError, type LoLClient } from '../../src/lol/client.js';
import { LoLPoller } from '../../src/lol/poller.js';
import type { GameInfo, LoLEvent, Marker } from '../../src/lol/types.js';

/** A Live Client that answers like the real one: every event so far, IDs from 0. */
function fakeClient(opts: { events: LoLEvent[]; notReadyPolls?: number; gameMode?: string; player?: string | null }) {
  let notReady = opts.notReadyPolls ?? 0;
  const client = {
    getGameStats: async () => ({ gameTime: 10, gameMode: opts.gameMode ?? 'ARAM', mapName: 'Map12' }),
    getEvents: async () => {
      if (notReady > 0) {
        notReady -= 1;
        throw new LoLEventsNotReadyError('');
      }
      return opts.events;
    },
    getActivePlayerName: async () => (opts.player === undefined ? 'Me#EUW' : opts.player),
    getChampionOf: async (riotId: string) => (riotId === 'Me#EUW' ? { key: 'KogMaw', name: "Kog'Maw" } : null),
  };
  return client as unknown as LoLClient;
}

const events: LoLEvent[] = [
  { EventID: 0, EventName: 'GameStart', EventTime: 0 },
  { EventID: 1, EventName: 'MinionsSpawning', EventTime: 30 },
  { EventID: 2, EventName: 'ChampionKill', EventTime: 95, KillerName: 'Me', VictimName: 'Them' },
];

let poller: LoLPoller | null = null;
afterEach(() => poller?.stop());

function run(client: LoLClient) {
  poller = new LoLPoller(client, { inGamePollMs: 1, outOfGamePollMs: 1 });
  const seen = { gameStart: 0, raw: [] as LoLEvent[], markers: [] as Marker[], info: [] as GameInfo[] };
  poller.on('game-start', () => (seen.gameStart += 1));
  poller.on('event', (e) => seen.raw.push(e));
  poller.on('marker', (m) => seen.markers.push(m));
  poller.on('game-info', (i) => seen.info.push(i));
  poller.start();
  return seen;
}

describe('LoLPoller', () => {
  it('handles the first event (GameStart has EventID 0) and every later one exactly once', async () => {
    const seen = run(fakeClient({ events }));
    await vi.waitFor(() => expect(seen.raw).toHaveLength(3));
    await new Promise((r) => setTimeout(r, 20)); // more polls return the same list
    expect(seen.raw.map((e) => e.EventID)).toEqual([0, 1, 2]);
    expect(seen.gameStart).toBe(1);
    expect(seen.markers.map((m) => m.type)).toEqual(['GameStart', 'ChampionKill']);
  });

  it('keeps polling through "not ready" answers', async () => {
    const seen = run(fakeClient({ events, notReadyPolls: 3 }));
    await vi.waitFor(() => expect(seen.raw).toHaveLength(3));
  });

  it('reports the game mode, then again once the active player and their champion are known', async () => {
    let player: string | null = null;
    const client = fakeClient({ events, gameMode: 'CHERRY' });
    (client as unknown as { getActivePlayerName: () => Promise<string | null> }).getActivePlayerName = async () => player;
    const seen = run(client);
    await vi.waitFor(() => expect(seen.info).toEqual([{ gameMode: 'CHERRY', mapName: 'Map12' }]));
    player = 'Me#EUW';
    await vi.waitFor(() => expect(seen.info).toHaveLength(2));
    expect(seen.info[1]).toEqual({
      gameMode: 'CHERRY',
      mapName: 'Map12',
      activePlayer: 'Me#EUW',
      champion: { key: 'KogMaw', name: "Kog'Maw" },
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(seen.info).toHaveLength(2);
  });
});
