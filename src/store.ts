import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Marker } from './lol/types.js';

export interface Session {
  id: string;
  dir: string;
  startedAt: string;
  markers: Marker[];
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

export async function finalizeSession(
  session: Session,
  info: { endedAt: string; markerCount: number; videoFile?: string },
): Promise<void> {
  // The user may have marked the session Kept, or named it, while it was recording.
  const prev = await readFile(join(session.dir, 'meta.json'), 'utf8')
    .then((raw) => JSON.parse(raw) as { kept?: unknown; title?: unknown })
    .catch(() => ({}) as { kept?: unknown; title?: unknown });
  const meta = {
    id: session.id,
    startedAt: session.startedAt,
    endedAt: info.endedAt,
    markerCount: info.markerCount,
    ...(info.videoFile ? { videoFile: info.videoFile } : {}),
    ...(prev.kept === true ? { kept: true } : {}),
    ...(typeof prev.title === 'string' && prev.title ? { title: prev.title } : {}),
  };
  await writeFile(join(session.dir, 'meta.json'), JSON.stringify(meta, null, 2));
  console.log(`[store] session ${session.id} finalized (${info.markerCount} markers)`);
}
