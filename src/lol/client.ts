import http from 'node:http';
import https from 'node:https';
import { championKeyFromRaw } from './match-info.js';
import { RIOT_ROOT_CA_PEM } from './riot-cert.js';
import type { GameEventData, LoLEvent, LoLGameStats } from './types.js';

export class LoLNotInGameError extends Error {
  constructor() {
    super('Not in a League game (Live Client unreachable)');
  }
}

/** The Live Client answered 400 to eventdata: events aren't ready yet (loading screen). */
export class LoLEventsNotReadyError extends Error {
  constructor(readonly body: string) {
    super(`Live Client events not ready (HTTP 400)${body ? `: ${body.slice(0, 200)}` : ''}`);
  }
}

/** The Live Client's TLS certificate did not chain to Riot's root CA. */
export class LoLCertificateError extends Error {
  constructor(cause: Error) {
    super(`Live Client TLS certificate rejected (not signed by Riot's root CA): ${cause.message}`);
  }
}

// TLS is scoped to this agent only: it trusts Riot's root CA and nothing else.
// The Live Client's leaf certificate is not issued for "127.0.0.1", so the
// hostname check is skipped — the CA pin is the trust anchor, and we only ever
// talk to loopback. Never disable TLS verification process-wide.
export const riotAgent = new https.Agent({
  ca: RIOT_ROOT_CA_PEM,
  checkServerIdentity: () => undefined,
  keepAlive: true,
});

const CERT_ERROR_CODES = new Set([
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_SIGNATURE_FAILURE',
  'CERT_UNTRUSTED',
]);

interface RawResponse {
  status: number;
  body: string;
}

const REQUEST_TIMEOUT_MS = 3000;

export class LoLClient {
  private readonly base: URL;

  constructor(baseUrl: string) {
    this.base = new URL(baseUrl);
    if (this.base.protocol !== 'https:' && this.base.protocol !== 'http:') {
      throw new Error(`LoL base URL must be http(s): ${baseUrl}`);
    }
  }

  private get(path: string): Promise<RawResponse> {
    const url = new URL(path, this.base);
    const isHttps = url.protocol === 'https:';
    const lib = isHttps ? https : http;
    return new Promise((resolve, reject) => {
      const req = lib.get(url, { ...(isHttps ? { agent: riotAgent } : {}), timeout: REQUEST_TIMEOUT_MS }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (body += chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
        res.on('error', reject);
      });
      req.on('timeout', () => req.destroy(new Error(`Live Client request timed out: ${url.pathname}`)));
      req.on('error', (err: NodeJS.ErrnoException) => {
        reject(err.code && CERT_ERROR_CODES.has(err.code) ? new LoLCertificateError(err) : err);
      });
    });
  }

  async getGameStats(): Promise<LoLGameStats | null> {
    const res = await this.get('/liveclientdata/gamestats');
    if (res.status === 404) return null;
    if (res.status < 200 || res.status >= 300) throw new Error(`gamestats HTTP ${res.status}`);
    const data = JSON.parse(res.body) as { gameTime: number; gameMode: string; mapName?: string };
    return { gameTime: data.gameTime, gameMode: data.gameMode, mapName: data.mapName };
  }

  /**
   * Every event of the current game so far: the caller skips the ones it has
   * seen by EventID. No query parameter is sent: the documented API has none
   * we can rely on, and a wrong one can make every request fail.
   */
  async getEvents(): Promise<LoLEvent[]> {
    const res = await this.get('/liveclientdata/eventdata');
    if (res.status === 404) throw new LoLNotInGameError();
    // The Live Client answers 400 while events aren't ready (loading screen).
    if (res.status === 400) throw new LoLEventsNotReadyError(res.body);
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`eventdata HTTP ${res.status}${res.body ? `: ${res.body.slice(0, 200)}` : ''}`);
    }
    const data = JSON.parse(res.body) as GameEventData;
    return Array.isArray(data.Events) ? data.Events : [];
  }

  /** The Riot ID of the player on this machine, or null if the game doesn't say yet. */
  async getActivePlayerName(): Promise<string | null> {
    const res = await this.get('/liveclientdata/activeplayername');
    if (res.status < 200 || res.status >= 300) return null;
    const name = JSON.parse(res.body) as unknown;
    return typeof name === 'string' && name ? name : null;
  }

  /** The champion the given player (Riot ID) is playing, or null if the game doesn't say. */
  async getChampionOf(riotId: string): Promise<{ key: string; name?: string } | null> {
    const res = await this.get('/liveclientdata/playerlist');
    if (res.status < 200 || res.status >= 300) return null;
    const players = JSON.parse(res.body) as unknown;
    if (!Array.isArray(players)) return null;
    const me = (players as Record<string, unknown>[]).find(
      (p) => p && (p.riotId === riotId || p.summonerName === riotId || `${String(p.riotIdGameName)}#${String(p.riotIdTagLine)}` === riotId),
    );
    const key = championKeyFromRaw(me?.rawChampionName);
    if (!me || !key) return null;
    return typeof me.championName === 'string' && me.championName ? { key, name: me.championName } : { key };
  }

  async isInGame(): Promise<boolean> {
    try {
      const stats = await this.getGameStats();
      return stats !== null;
    } catch {
      return false;
    }
  }
}
