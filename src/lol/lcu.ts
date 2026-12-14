// The League client's local API (LCU): read-only, for the match history that
// says a finished game's queue and outcome. The client writes its port and a
// password to <install>/lockfile while it runs; without it there's no client.
import https from 'node:https';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { riotAgent } from './client.js';

const DEFAULT_INSTALL = 'C:\\Riot Games\\League of Legends';
const PRODUCT_SETTINGS =
  'C:\\ProgramData\\Riot Games\\Metadata\\league_of_legends.live\\league_of_legends.live.product_settings.yaml';
const REQUEST_TIMEOUT_MS = 5000;

/** Where League is installed: the Riot Client's record of it, else the default folder. */
export async function leagueInstallDir(): Promise<string> {
  const yaml = await readFile(PRODUCT_SETTINGS, 'utf8').catch(() => '');
  const m = /^\s*product_install_full_path:\s*"?([^"\r\n]+)"?\s*$/m.exec(yaml);
  return m ? m[1]!.trim() : DEFAULT_INSTALL;
}

export function gameLogsDir(installDir: string): string {
  return join(installDir, 'Logs', 'GameLogs');
}

export interface Lockfile {
  port: number;
  password: string;
}

/** "LeagueClient:<pid>:<port>:<password>:https" */
export function parseLockfile(text: string): Lockfile | null {
  const parts = text.trim().split(':');
  if (parts.length < 5) return null;
  const port = Number(parts[2]);
  const password = parts[3] ?? '';
  if (!Number.isInteger(port) || port <= 0 || port > 65535 || !password) return null;
  return { port, password };
}

export class LcuClient {
  constructor(private installDir: () => Promise<string> = leagueInstallDir) {}

  /** GET a path; null when the client isn't running or doesn't answer 2xx. */
  async get(path: string): Promise<unknown> {
    const lock = parseLockfile(await readFile(join(await this.installDir(), 'lockfile'), 'utf8').catch(() => ''));
    if (!lock) return null;
    const auth = Buffer.from(`riot:${lock.password}`).toString('base64');
    return new Promise((resolve) => {
      const req = https.get(
        { host: '127.0.0.1', port: lock.port, path, agent: riotAgent, timeout: REQUEST_TIMEOUT_MS, headers: { Authorization: `Basic ${auth}`, Accept: 'application/json' } },
        (res) => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (c: string) => (body += c));
          res.on('end', () => {
            if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) return resolve(null);
            try {
              resolve(JSON.parse(body) as unknown);
            } catch {
              resolve(null);
            }
          });
          res.on('error', () => resolve(null));
        },
      );
      req.on('timeout', () => req.destroy());
      req.on('error', (err) => {
        console.log(`[lcu] ${path}: ${err.message}`);
        resolve(null);
      });
    });
  }

  /** The current player's recent games, newest first. */
  matchHistory(): Promise<unknown> {
    return this.get('/lol-match-history/v1/products/lol/current-summoner/matches?begIndex=0&endIndex=40');
  }
}
