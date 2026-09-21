// Riot's Live Client uses a self-signed cert on localhost.
// For this localhost-only POC we disable TLS verification.
// Production Electron app should pin the cert instead.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

import { LoLClient } from './lol/client.js';
import { LoLPoller } from './lol/poller.js';
import { createObsClient } from './obs/client.js';
import {
  missingExeHint,
  OBS_EXE_MISSING,
  OBS_WS_TIMEOUT,
  startManagedObs,
  wsTimeoutHint,
  type ManagedObsHandle,
} from './obs/manager.js';
import { Recorder } from './recorder.js';
import { loadConfig, printHelp } from './config.js';

if (process.argv.includes('--help')) {
  printHelp();
  process.exit(0);
}

const config = loadConfig();

console.log(`
=== league-recorder POC (managed portable OBS) ===
LoL Live Client : ${config.lolBaseUrl}
OBS             : ${config.mockObs ? 'MOCK (fake)' : `managed portable (port ${config.obsPort})`}
Output          : ${config.outDir}
Stop delay      : ${config.stopDelaySec}s
`);

const lol = new LoLClient(config.lolBaseUrl);
const poller = new LoLPoller(lol, {
  inGamePollMs: config.inGamePollMs,
  outOfGamePollMs: config.outOfGamePollMs,
});
let managed: ManagedObsHandle | null = null;
const obs = createObsClient({ url: '', mock: config.mockObs });

if (!config.mockObs) {
  try {
    managed = await startManagedObs({
      exePath: config.obsExe,
      port: config.obsPort,
      collection: config.obsCollection,
      profile: config.obsProfile,
      scene: config.obsScene,
      outDir: config.outDir,
      visible: config.obsVisible,
      monitor: config.obsMonitor,
    });
    obs.configure(managed.url, managed.password);
  } catch (err) {
    const code = (err as Error & { code?: string }).code;
    console.error(`[obs] managed start failed: ${(err as Error).message}`);
    if (code === OBS_EXE_MISSING) console.error(missingExeHint());
    if (code === OBS_WS_TIMEOUT) console.error(wsTimeoutHint(config.obsPort));
    process.exit(1);
  }
}
const recorder = new Recorder(poller, obs, { outDir: config.outDir, stopDelaySec: config.stopDelaySec });

try {
  await obs.connect();
} catch (err) {
  console.error(`[obs] connect failed: ${(err as Error).message}`);
  console.error(`Tip: run with --mock-obs for testing, or check vendor/obs-portable/obs-managed.log`);
  await managed?.stop().catch(() => undefined);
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
  await managed?.stop().catch(() => undefined);
  process.exit(0);
}
