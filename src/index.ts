// Riot's Live Client uses a self-signed cert on localhost.
// For this localhost-only POC we disable TLS verification.
// Production Electron app should pin the cert instead.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

import { LoLClient } from './lol/client.js';
import { LoLPoller } from './lol/poller.js';
import { createObsClient } from './obs/client.js';
import { Recorder } from './recorder.js';
import { loadConfig, printHelp } from './config.js';

if (process.argv.includes('--help')) {
  printHelp();
  process.exit(0);
}

const config = loadConfig();

console.log(`
=== league-recorder POC ===
LoL Live Client : ${config.lolBaseUrl}
OBS             : ${config.mockObs ? 'MOCK (fake)' : config.obsUrl}
Output          : ${config.outDir}
Stop delay      : ${config.stopDelaySec}s
`);

const lol = new LoLClient(config.lolBaseUrl);
const poller = new LoLPoller(lol, {
  inGamePollMs: config.inGamePollMs,
  outOfGamePollMs: config.outOfGamePollMs,
});
const obs = createObsClient({ url: config.obsUrl, password: config.obsPassword, mock: config.mockObs });
const recorder = new Recorder(poller, obs, { outDir: config.outDir, stopDelaySec: config.stopDelaySec });

try {
  await obs.connect();
} catch (err) {
  console.error(`[obs] connect failed: ${(err as Error).message}`);
  console.error(`Tip: start OBS with WebSocket Server enabled, or run with --mock-obs`);
  process.exit(1);
}

recorder.attach();
poller.start();
console.log('[main] watching for League matches... Ctrl+C to exit');

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

async function shutdown(signal: string): Promise<void> {
  console.log(`\n[main] ${signal}, shutting down...`);
  poller.stop();
  await recorder.shutdown();
  await obs.disconnect().catch(() => undefined);
  process.exit(0);
}
