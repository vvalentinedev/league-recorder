import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendEvent, createSession, finalizeSession, setSessionGame } from '../src/store.js';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'lr-store-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const readMeta = async (dir: string) => JSON.parse(await readFile(join(dir, 'meta.json'), 'utf8')) as Record<string, unknown>;

describe('session game data', () => {
  it('keeps raw events in order, even when written without waiting', async () => {
    const s = await createSession(root);
    await Promise.all(
      Array.from({ length: 50 }, (_, i) => appendEvent(s, { EventID: i, EventName: 'ChampionKill', EventTime: i })),
    );
    const lines = (await readFile(join(s.dir, 'events.jsonl'), 'utf8')).trim().split('\n');
    expect(lines.map((l) => (JSON.parse(l) as { EventID: number }).EventID)).toEqual([...Array(50).keys()]);
  });

  it('records the game in meta.json and keeps it, and user edits, when finalized', async () => {
    const s = await createSession(root);
    const game = { gameMode: 'ARAM', mapName: 'Map12', activePlayer: 'Me#EUW' };
    const pending = setSessionGame(s, game);
    // finalize waits for the pending meta write instead of racing it
    await finalizeSession(s, { endedAt: '2026-12-14T00:00:00.000Z', markerCount: 0 });
    await pending;
    expect(await readMeta(s.dir)).toMatchObject({ id: s.id, game, endedAt: '2026-12-14T00:00:00.000Z' });

    const s2 = await createSession(root + '-2');
    await writeFile(join(s2.dir, 'meta.json'), JSON.stringify({ id: s2.id, startedAt: s2.startedAt, title: 'Pentakill' }));
    await setSessionGame(s2, game);
    expect(await readMeta(s2.dir)).toMatchObject({ title: 'Pentakill', game });
    await rm(root + '-2', { recursive: true, force: true });
  });
});
