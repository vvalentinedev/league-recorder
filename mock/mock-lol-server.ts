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
// Events come out every ~8 s of wall time, but their EventTime is a real
// game's clock (GameEnd at 27:05), so the game isn't taken for a remake.

const PORT = Number(process.env.MOCK_LOL_PORT ?? 2998);
// e.g. MOCK_LOL_MODE=ARAM or CHERRY (Arena) to test other modes.
const GAME_MODE = process.env.MOCK_LOL_MODE ?? 'CLASSIC';
const ACTIVE_PLAYER = 'MockPlayer#MOCK';
const startedAt = Date.now();

interface MockEvent {
  EventID: number;
  EventName: string;
  EventTime: number;
  [k: string]: unknown;
}

function buildTimeline(): MockEvent[] {
  return [
    { EventID: 0, EventName: 'GameStart', EventTime: 0 },
    { EventID: 1, EventName: 'FirstBlood', EventTime: 200, KillerName: 'MockPlayer', VictimName: 'EnemyMid', Assisters: [] },
    { EventID: 2, EventName: 'ChampionKill', EventTime: 375, KillerName: 'MockPlayer', VictimName: 'EnemyADC', Assisters: ['AllySupport'] },
    { EventID: 3, EventName: 'DragonKill', EventTime: 625, KillerName: 'MockPlayer', DragonType: 'Infernal' },
    { EventID: 4, EventName: 'TurretKilled', EventTime: 875, KillerName: 'MockPlayer', TurretKilled: 'Turret_T2_L_MID_PN' },
    { EventID: 5, EventName: 'MultiKill', EventTime: 1125, KillerName: 'MockPlayer', KillStreak: 2 },
    { EventID: 6, EventName: 'BaronKill', EventTime: 1375, KillerName: 'MockPlayer' },
    { EventID: 7, EventName: 'GameEnd', EventTime: 1625, Result: 'Win' },
  ];
}

// Release one event every ~8s of wall time to simulate a live game.
const TIMELINE = buildTimeline();
const EVENT_EVERY_MS = 8000;
const GAME_OVER_AFTER_MS = TIMELINE.length * EVENT_EVERY_MS + 20000;

function elapsed(): number {
  return Date.now() - startedAt;
}

// Like the real Live Client: every event so far, starting at EventID 0.
function visibleEvents(): MockEvent[] {
  const n = Math.min(TIMELINE.length, Math.floor(elapsed() / EVENT_EVERY_MS) + 1);
  return TIMELINE.slice(0, n);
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
    sendJson(res, { gameTime, gameMode: GAME_MODE, mapName: 'Map11' });
    return;
  }

  if (url.pathname === '/liveclientdata/eventdata') {
    sendJson(res, { Events: visibleEvents() });
    return;
  }

  if (url.pathname === '/liveclientdata/activeplayername') {
    sendJson(res, ACTIVE_PLAYER);
    return;
  }

  if (url.pathname === '/liveclientdata/playerlist') {
    sendJson(res, [
      { riotId: ACTIVE_PLAYER, championName: "Kog'Maw", rawChampionName: 'game_character_displayname_KogMaw', team: 'ORDER' },
      { riotId: 'Enemy#MOCK', championName: 'Wukong', rawChampionName: 'game_character_displayname_MonkeyKing', team: 'CHAOS' },
    ]);
    return;
  }

  if (url.pathname === '/liveclientdata/allgamedata') {
    sendJson(res, {
      gameData: { gameTime: Math.floor(elapsed() / 1000), gameMode: GAME_MODE },
      events: { Events: visibleEvents() },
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
