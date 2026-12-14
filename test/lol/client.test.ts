import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { LoLCertificateError, LoLClient, LoLEventsNotReadyError, LoLNotInGameError } from '../../src/lol/client.js';

const fixture = (f: string) => readFileSync(new URL(`../fixtures/${f}`, import.meta.url));

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;
const servers: http.Server[] = [];

async function listen(server: http.Server): Promise<number> {
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return (server.address() as AddressInfo).port;
}

const routes: Handler = (req, res) => {
  if (req.url === '/liveclientdata/gamestats') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ gameTime: 12.5, gameMode: 'CLASSIC', mapName: 'Map11' }));
    return;
  }
  if (req.url === '/liveclientdata/eventdata') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ Events: [{ EventID: 0, EventName: 'GameStart', EventTime: 0 }] }));
    return;
  }
  if (req.url === '/liveclientdata/activeplayername') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify('Me#EUW'));
    return;
  }
  res.writeHead(404);
  res.end();
};

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});

describe('LoLClient', () => {
  it('talks plain http (mock server)', async () => {
    const port = await listen(http.createServer(routes));
    const client = new LoLClient(`http://127.0.0.1:${port}`);
    await expect(client.getGameStats()).resolves.toEqual({ gameTime: 12.5, gameMode: 'CLASSIC', mapName: 'Map11' });
    await expect(client.getEvents()).resolves.toEqual([{ EventID: 0, EventName: 'GameStart', EventTime: 0 }]);
    await expect(client.getActivePlayerName()).resolves.toBe('Me#EUW');
  });

  it('reports 400 from eventdata as "not ready" instead of hiding it', async () => {
    const port = await listen(
      http.createServer((_req, res) => {
        res.writeHead(400);
        res.end('not ready');
      }),
    );
    const client = new LoLClient(`http://127.0.0.1:${port}`);
    await expect(client.getEvents()).rejects.toBeInstanceOf(LoLEventsNotReadyError);
    await expect(client.getActivePlayerName()).resolves.toBeNull();
  });

  it('maps 404 to "not in game"', async () => {
    const port = await listen(http.createServer((_req, res) => (res.writeHead(404), res.end())));
    const client = new LoLClient(`http://127.0.0.1:${port}`);
    await expect(client.getGameStats()).resolves.toBeNull();
    await expect(client.getEvents()).rejects.toBeInstanceOf(LoLNotInGameError);
  });

  it('rejects an https server whose certificate is not signed by Riot', async () => {
    const port = await listen(
      https.createServer({ key: fixture('untrusted-key.pem'), cert: fixture('untrusted-cert.pem') }, routes),
    );
    const client = new LoLClient(`https://127.0.0.1:${port}`);
    await expect(client.getGameStats()).rejects.toBeInstanceOf(LoLCertificateError);
    expect(await client.isInGame()).toBe(false);
  });

  it('does not weaken TLS for the rest of the process', () => {
    expect(process.env.NODE_TLS_REJECT_UNAUTHORIZED).toBeUndefined();
  });

  it('refuses non-http base URLs', () => {
    expect(() => new LoLClient('file:///etc/passwd')).toThrow();
  });
});
