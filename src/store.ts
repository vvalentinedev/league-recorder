import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { GameInfo, LoLEvent, Marker } from './lol/types.js';

export interface Session {
  id: string;
  dir: string;
  startedAt: string;
  markers: Marker[];
  game?: GameInfo;
}

export async function createSession(outDir: string): Promise<Session> {
  const id = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = join(outDir, id);
  await mkdir(dir, { recursive: true });
  const session: Session = { id, dir, startedAt: new Date().toISOString(), markers: [] };
  await writeFile(join(dir, 'meta.json'), JSON.stringify({ id, startedAt: session.startedAt }, null, 2));
  await writeFile(join(dir, 'markers.json'), '[]');
  console.log(`[store] new session ${id} -> ${dir}`);
  return session;
}

export async function appendMarker(session: Session, marker: Marker): Promise<void> {
  session.markers.push(marker);
  await writeFile(join(session.dir, 'markers.json'), JSON.stringify(session.markers, null, 2));
  await appendFile(join(session.dir, 'markers.jsonl'), JSON.stringify(marker) + '\n');
}

/**
 * Every raw Live Client event, one JSON object per line (events.jsonl). Markers
 * are derived from these: keeping them lets key moments be re-derived for
 * recordings made before the rules changed.
 */
export function appendEvent(session: Session, event: LoLEvent): Promise<void> {
  return queued(session, () => appendFile(join(session.dir, 'events.jsonl'), JSON.stringify(event) + '\n'));
}

/** Adds to what meta.json says about the game (mode, champion, result, ...), keeping the rest of the file. */
export function setSessionGame(session: Session, update: GameInfo): Promise<void> {
  const game = { ...session.game, ...update };
  session.game = game;
  return queued(session, async () => {
    const prev = await readFile(join(session.dir, 'meta.json'), 'utf8')
      .then((raw) => JSON.parse(raw) as Record<string, unknown>)
      .catch(() => ({ id: session.id, startedAt: session.startedAt }));
    await writeFile(join(session.dir, 'meta.json'), JSON.stringify({ ...prev, game }, null, 2));
  });
}

// Event listeners fire without waiting for each other: writes to one session's
// files go through a queue so lines keep their order and meta.json isn't torn.
const writeQueues = new WeakMap<Session, Promise<void>>();

function queued(session: Session, write: () => Promise<void>): Promise<void> {
  const next = (writeQueues.get(session) ?? Promise.resolve()).then(write);
  writeQueues.set(session, next.catch(() => undefined));
  return next;
}

export async function finalizeSession(
  session: Session,
  info: { endedAt: string; markerCount: number; videoFile?: string },
): Promise<void> {
  await writeQueues.get(session);
  // The user may have marked the session Kept, or named it, while it was recording.
  const prev = await readFile(join(session.dir, 'meta.json'), 'utf8')
    .then((raw) => JSON.parse(raw) as { kept?: unknown; title?: unknown })
    .catch(() => ({}) as { kept?: unknown; title?: unknown });
  const meta = {
    id: session.id,
    startedAt: session.startedAt,
    endedAt: info.endedAt,
    markerCount: info.markerCount,
    ...(session.game ? { game: session.game } : {}),
    ...(info.videoFile ? { videoFile: info.videoFile } : {}),
    ...(prev.kept === true ? { kept: true } : {}),
    ...(typeof prev.title === 'string' && prev.title ? { title: prev.title } : {}),
  };
  await writeFile(join(session.dir, 'meta.json'), JSON.stringify(meta, null, 2));
  console.log(`[store] session ${session.id} finalized (${info.markerCount} markers)`);
}
