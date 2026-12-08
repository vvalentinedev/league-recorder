import http from 'node:http';
import https from 'node:https';
import { RIOT_ROOT_CA_PEM } from './riot-cert.js';
import type { GameEventData, LoLEvent, LoLGameStats } from './types.js';

export class LoLNotInGameError extends Error {
  constructor() {
    super('Not in a League game (Live Client unreachable)');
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
const riotAgent = new https.Agent({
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

  async getEvents(sinceEventId = 0): Promise<LoLEvent[]> {
    const res = await this.get(`/liveclientdata/eventdata?eventNumber=${sinceEventId}`);
    if (res.status === 404) throw new LoLNotInGameError();
    // Real Live Client returns 400 when events aren't ready yet (loading screen)
    // or when eventNumber is ahead of the latest EventID. Treat as "no new events".
    if (res.status === 400) return [];
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`eventdata HTTP ${res.status}${res.body ? `: ${res.body.slice(0, 200)}` : ''}`);
    }
    const data = JSON.parse(res.body) as GameEventData;
    return Array.isArray(data.Events) ? data.Events : [];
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
