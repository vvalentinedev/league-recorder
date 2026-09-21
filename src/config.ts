export interface AppConfig {
  obsPort: number;
  obsExe?: string;
  obsCollection: string;
  obsProfile: string;
  obsScene: string;
  obsMonitor: number;
  obsVisible: boolean;
  mockObs: boolean;
  lolBaseUrl: string;
  inGamePollMs: number;
  outOfGamePollMs: number;
  stopDelaySec: number;
  outDir: string;
}

function arg(name: string): string | undefined {
  const prefix = `--${name}=`;
  const found = process.argv.find((a) => a.startsWith(prefix));
  if (found) return found.slice(prefix.length);
  const idx = process.argv.indexOf(`--${name}`);
  if (idx !== -1 && process.argv[idx + 1] && !process.argv[idx + 1]!.startsWith('--')) {
    return process.argv[idx + 1];
  }
  return undefined;
}

function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

export function loadConfig(): AppConfig {
  return {
    obsPort: Number(arg('obs-port') ?? process.env.OBS_PORT ?? 4455),
    obsExe: arg('obs-exe') ?? process.env.OBS_EXE ?? undefined,
    obsCollection: arg('obs-collection') ?? process.env.OBS_COLLECTION ?? 'League Recorder',
    obsProfile: arg('obs-profile') ?? process.env.OBS_PROFILE ?? 'League Recorder',
    obsScene: arg('obs-scene') ?? process.env.OBS_SCENE ?? 'League Recorder',
    obsMonitor: Number(arg('obs-monitor') ?? process.env.OBS_MONITOR ?? -1),
    obsVisible: hasFlag('obs-visible') || process.env.OBS_VISIBLE === '1',
    mockObs: hasFlag('mock-obs') || process.env.MOCK_OBS === '1',
    lolBaseUrl: arg('lol-url') ?? process.env.LOL_BASE_URL ?? 'https://127.0.0.1:2999',
    inGamePollMs: Number(arg('poll-ms') ?? process.env.POLL_MS ?? 1000),
    outOfGamePollMs: Number(arg('idle-poll-ms') ?? process.env.IDLE_POLL_MS ?? 5000),
    stopDelaySec: Number(arg('stop-delay-sec') ?? process.env.STOP_DELAY_SEC ?? 0),
    outDir: arg('out') ?? process.env.OUT_DIR ?? './recordings',
  };
}

export function printHelp(): void {
  console.log(`
league-recorder POC (managed portable OBS only)

Usage:
  npm run poc -- [options]

Options:
  --obs-port=4455                   Portable OBS WebSocket port (auto-bumps if busy)
  --obs-exe=<path>                  Override portable OBS exe (debug only)
  --obs-collection="League Recorder"  Scene collection (seeded from assets/obs)
  --obs-profile="League Recorder"     OBS profile (seeded from assets/obs)
  --obs-scene="League Recorder"       Scene to record
  --obs-monitor=-1                  Monitor index for display fallback (-1 = primary/auto)
  --obs-visible                   Show OBS window (preview check) instead of hidden tray
  --mock-obs                      Use fake OBS (for testing without OBS)
  --lol-url=https://127.0.0.1:2999  Live Client base URL (use http://127.0.0.1:2998 with mock)
  --poll-ms=1000                  In-game poll interval
  --idle-poll-ms=5000             Out-of-game poll interval
  --stop-delay-sec=0              Delay after GameEnd before StopRecord (0 = immediate)
  --out=./recordings              Output dir for sessions (also used as OBS RecFilePath)
  --help                          Show this help
`);
}
