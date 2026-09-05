export interface AppConfig {
  obsUrl: string;
  obsPassword?: string;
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
    obsUrl: arg('obs-url') ?? process.env.OBS_URL ?? 'ws://localhost:4455',
    obsPassword: arg('obs-password') ?? process.env.OBS_PASSWORD ?? undefined,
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
league-recorder POC

Usage:
  npm run poc -- [options]

Options:
  --obs-url=ws://localhost:4455   OBS WebSocket URL
  --obs-password=secret           OBS WebSocket password
  --mock-obs                      Use fake OBS (for testing without OBS)
  --lol-url=https://127.0.0.1:2999  Live Client base URL (use http://127.0.0.1:2998 with mock)
  --poll-ms=1000                  In-game poll interval
  --idle-poll-ms=5000             Out-of-game poll interval
  --stop-delay-sec=0              Delay after GameEnd before StopRecord (0 = immediate)
  --out=./recordings              Output dir for sessions
  --help                          Show this help
`);
}
