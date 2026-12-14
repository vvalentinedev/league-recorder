// Completes what a session knows about its match once the game is over:
//  1. the game's own log (Logs/GameLogs) names the game id and the local
//     player's champion, also for recordings made before the app saved them;
//  2. the League client's match history, found by game id, says the queue
//     (ranked or not) and the final outcome (remakes, Arena placement);
//  3. Data Dragon gives the champion's display name and icon.
// Every step is best effort: a missing log or a closed client leaves the
// session as it was, to be completed on a later run.
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { ChampionAssets } from '../../lol/ddragon.js';
import { findClientMatch, isChampionKey, parseGameLog, pickGameLogFolder } from '../../lol/match-info.js';
import type { GameInfo } from '../../lol/types.js';
import { readMeta, sessionDir, writeMeta, type LibraryOptions } from './library.js';

export interface EnrichDeps {
  /** <League install>/Logs/GameLogs, or null if League isn't found. */
  gameLogsDir(): Promise<string | null>;
  /** The League client's match history, or null when the client isn't running. */
  matchHistory(): Promise<unknown>;
  champions: ChampionAssets;
  now?: () => number;
}

// Match history only reaches back a few dozen games.
const CLIENT_LOOKUP_MAX_AGE_MS = 14 * 24 * 3600_000;

export function asGameInfo(v: unknown): GameInfo {
  return v && typeof v === 'object' && !Array.isArray(v) ? { ...(v as GameInfo) } : {};
}

/** Completes the given sessions (all of them by default); returns the ids that changed. */
export async function enrichSessions(opts: LibraryOptions, deps: EnrichDeps, only?: readonly string[]): Promise<string[]> {
  const ids = only ?? (await readdir(opts.recordingsDir).catch(() => [] as string[]));
  const now = deps.now?.() ?? Date.now();
  let logFolders: { dir: string; names: string[] } | null | undefined;
  let history: unknown;
  let historyLoaded = false;
  const changed: string[] = [];

  for (const id of ids) {
    if (id === opts.activeId) continue;
    let dir: string;
    try {
      dir = sessionDir(opts.recordingsDir, id);
    } catch {
      continue;
    }
    const meta = await readMeta(dir);
    if (!meta) continue;
    const game = asGameInfo(meta.game);
    const before = JSON.stringify(game);
    const startedMs = typeof meta.startedAt === 'string' ? Date.parse(meta.startedAt) : NaN;
    let iconAdded = false;

    try {
      if (!game.logChecked && (!game.gameId || !game.champion) && Number.isFinite(startedMs)) {
        if (logFolders === undefined) {
          const logs = await deps.gameLogsDir().catch(() => null);
          logFolders = logs ? { dir: logs, names: await readdir(logs).catch(() => []) } : null;
        }
        const folder = logFolders && pickGameLogFolder(logFolders.names, startedMs);
        if (logFolders && folder) {
          const files = await readdir(join(logFolders.dir, folder)).catch(() => [] as string[]);
          const log = files.find((f) => f.endsWith('_r3dlog.txt'));
          const info = log ? parseGameLog(await readFile(join(logFolders.dir, folder, log), 'utf8').catch(() => '')) : null;
          if (info?.gameId && !game.gameId) game.gameId = info.gameId;
          if (info?.championKey && !game.champion) game.champion = { key: info.championKey };
        }
        game.logChecked = true;
      }

      if (game.gameId && game.resultSource !== 'client' && now - startedMs < CLIENT_LOOKUP_MAX_AGE_MS) {
        if (!historyLoaded) {
          history = await deps.matchHistory().catch(() => null);
          historyLoaded = true;
        }
        const match = history ? findClientMatch(history, game.gameId) : null;
        if (match) {
          if (match.queueId !== null) game.queueId = match.queueId;
          if (match.gameMode) game.gameMode = match.gameMode;
          if (match.result) game.result = match.result;
          if (match.placement !== null) game.placement = match.placement;
          game.resultSource = 'client';
          if (!game.champion && match.championId !== null) {
            const key = await deps.champions.keyOfId(match.championId);
            if (key) game.champion = { key };
          }
        }
      }

      if (game.champion && isChampionKey(game.champion.key)) {
        if (!game.champion.name) {
          const name = await deps.champions.nameOf(game.champion.key);
          if (name) game.champion = { ...game.champion, name };
        }
        const icon = deps.champions.iconPath(game.champion.key);
        const had = icon ? await stat(icon).then(() => true, () => false) : true;
        iconAdded = !had && (await deps.champions.ensureIcon(game.champion.key).catch(() => false));
      }
    } catch (err) {
      console.log(`[match] ${id}: ${(err as Error).message}`);
    }

    if (JSON.stringify(game) !== before) {
      // Re-read: the user may have renamed or kept it meanwhile.
      const fresh = await readMeta(dir);
      if (fresh) await writeMeta(dir, { ...fresh, game });
      changed.push(id);
    } else if (iconAdded) changed.push(id);
  }
  return changed;
}
