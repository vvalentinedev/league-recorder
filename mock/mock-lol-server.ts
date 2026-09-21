import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

// Simulates the League Live Client Data API so you can test without a real game.
// Timeline (accelerated mock match, ~70s):
//   0s  GameStart
//   8s  FirstBlood
//   15s ChampionKill
//   25s DragonKill
//   35s TurretKilled
//   45s MultiKill
//   55s BaronKill
//   65s GameEnd (victory)
// After +20s the server returns 404 like the real client after game exit.

const PORT = Number(process.env.MOCK_LOL_PORT ?? 2998);
const startedAt = Date.now();

interface MockEvent {
  EventID: number;
  EventName: string;
  EventTime: number;
  [k: string]: unknown;
}

function buildTimeline(): MockEvent[] {
  return [
    { EventID: 1, EventName: 'GameStart', EventTime: 0 },
    { EventID: 2, EventName: 'FirstBlood', EventTime: 8, KillerName: 'MockPlayer', VictimName: 'EnemyMid', Assisters: [] },
    { EventID: 3, EventName: 'ChampionKill', EventTime: 15, KillerName: 'MockPlayer', VictimName: 'EnemyADC', Assisters: ['AllySupport'] },
    { EventID: 4, EventName: 'DragonKill', EventTime: 25, KillerName: 'MockPlayer', DragonType: 'Infernal' },
    { EventID: 5, EventName: 'TurretKilled', EventTime: 35, KillerName: 'MockPlayer', TurretKilled: 'Turret_T2_L_MID_PN' },
    { EventID: 6, EventName: 'MultiKill', EventTime: 45, KillerName: 'MockPlayer', KillStreak: 2 },
    { EventID: 7, EventName: 'BaronKill', EventTime: 55, KillerName: 'MockPlayer' },
    { EventID: 8, EventName: 'GameEnd', EventTime: 65, Result: 'Win' },
  ];
}

// Release one event every ~8s of wall time to simulate a live game.
const TIMELINE = buildTimeline();
const EVENT_EVERY_MS = 8000;
const GAME_OVER_AFTER_MS = TIMELINE.length * EVENT_EVERY_MS + 20000;

function elapsed(): number {
  return Date.now() - startedAt;
}

function visibleEvents(sinceId: number): MockEvent[] {
  const n = Math.min(TIMELINE.length, Math.floor(elapsed() / EVENT_EVERY_MS) + 1);
  return TIMELINE.slice(0, n).filter((e) => e.EventID > sinceId);
}

function sendJson(res: ServerResponse, obj: unknown): void {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(obj));
}

const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  const url = new URL(req.url ?? '/', 'http://localhost');

  if (elapsed() > GAME_OVER_AFTER_MS) {
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'no game' }));
    return;
  }

  if (url.pathname === '/liveclientdata/gamestats') {
    const gameTime = Math.floor(elapsed() / 1000);
    sendJson(res, { gameTime, gameMode: 'CLASSIC', mapName: 'SummonersRift' });
    return;
  }

  if (url.pathname === '/liveclientdata/eventdata') {
    const since = Number(url.searchParams.get('eventNumber') ?? 0);
    sendJson(res, { Events: visibleEvents(Number.isNaN(since) ? 0 : since) });
    return;
  }

  if (url.pathname === '/liveclientdata/allgamedata') {
    sendJson(res, {
      gameData: { gameTime: Math.floor(elapsed() / 1000), gameMode: 'CLASSIC' },
      events: { Events: visibleEvents(0) },
    });
    return;
  }

  res.writeHead(404);
  res.end('not found');
});

server.listen(PORT, () => {
  console.log(`[mock-lol] Live Client mock on http://127.0.0.1:${PORT}`);
  console.log(`[mock-lol] Scripted match: ${TIMELINE.length} events over ~${(TIMELINE.length * EVENT_EVERY_MS) / 1000}s, then 404`);
  console.log(`[mock-lol] Test with: npm run poc -- --mock-obs --lol-url=http://127.0.0.1:${PORT} --stop-delay-sec=3`);
});
