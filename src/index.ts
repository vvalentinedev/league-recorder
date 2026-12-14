// TLS to the Live Client is verified against Riot's root CA inside LoLClient
// (see src/lol/riot-cert.ts) — no process-wide TLS override.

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

// Fits the game capture to the canvas; the display fallback only shows while the game isn't hooked.
const syncCapture = () => obs.syncCapture().catch((err: Error) => console.warn(`[obs] capture sync failed: ${err.message}`));
void syncCapture();
setInterval(() => void syncCapture(), 3000).unref();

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
