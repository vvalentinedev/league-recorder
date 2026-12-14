import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cp, mkdir, readdir, readFile, rm, writeFile, stat, open } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { OBSWebSocket } from 'obs-websocket-js';
import { DISPLAY_FALLBACK_INPUT } from './capture.js';
import { pickMonitor, type MonitorItem } from './monitor.js';
import { withNotReadyRetry } from './client.js';
import { assetsDir, obsExeIn, packageRoot } from '../app-paths.js';
import { endTask, runTask, type ElevatedTask } from './elevated.js';

export const OBS_WS_TIMEOUT = 'OBS_WS_TIMEOUT';
export const OBS_EXE_MISSING = 'OBS_EXE_MISSING';

export interface ManagedObsOptions {
  exePath?: string;
  port: number;
  password?: string;
  collection: string;
  profile: string;
  scene: string;
  outDir: string;
  visible?: boolean;
  monitor?: number;
  /** The portable OBS folder (bin/, data/, config/). Default: the repo's vendor/obs-portable. */
  obsDir?: string;
}

export interface ManagedObsHandle {
  /** Unknown for the admin OBS (started by the scheduled task). */
  pid: number | undefined;
  /** True when OBS runs as admin through the game-capture task. */
  elevated: boolean;
  url: string;
  password: string;
  logPath: string;
  stop: () => Promise<void>;
}

// Assets (assets/obs) and the dev OBS (vendor/) sit at the package root.
const repoRoot = packageRoot;

/** The dev checkout's OBS (fetched by `npm run fetch:obs`). */
export function vendorObsDir(): string {
  return join(repoRoot(), 'vendor', 'obs-portable');
}

export function defaultPassword(): string {
  return randomBytes(16).toString('hex');
}

export async function resolveObsExe(explicit?: string, obsDir?: string): Promise<string | null> {
  if (explicit) {
    try {
      await stat(explicit);
      return explicit;
    } catch {
      return explicit;
    }
  }
  if (process.env.OBS_EXE) {
    try {
      await stat(process.env.OBS_EXE);
      return process.env.OBS_EXE;
    } catch {
      return process.env.OBS_EXE;
    }
  }
  if (obsDir) {
    const exe = obsExeIn(obsDir);
    return (await stat(exe).catch(() => null)) ? exe : null;
  }
  const root = repoRoot();
  const candidates = [
    join(root, 'vendor/obs-portable/bin/64bit/obs64.exe'),
    join(root, 'vendor/obs-portable/bin/64bit/obs.exe'),
    join(root, 'vendor/OBS-Studio-Portable/bin/64bit/obs64.exe'),
  ];
  for (const c of candidates) {
    if (!isAbsolute(c)) continue;
    try {
      await stat(c);
      return c;
    } catch {
      continue;
    }
  }
  return null;
}

export function missingExeHint(): string {
  return (
    'Managed portable OBS exe not found. It ships with the installer; for dev fetch it:\n' +
    '  powershell -ExecutionPolicy Bypass -File scripts/fetch-obs.ps1\n' +
    '  Or: npm run fetch:obs (Windows) — debug override: --obs-exe=<path> / OBS_EXE=<path>, or --mock-obs for tests'
  );
}

export function wsTimeoutHint(port: number): string {
  return (
    `OBS started but its WebSocket server never opened on 127.0.0.1:${port}.\n` +
    `  - Another OBS (desktop or orphaned managed pid) may already hold the port: check "netstat -ano | findstr ${port}" and close it, or pass --obs-port=<free>\n` +
    `  - First portable boot can be slow (plugin scan) or blocked by a Safe Mode / first-run dialog; launch the portable exe once visibly to clear it\n` +
    `  - Real OBS session logs: <OBS folder>/config/obs-studio/logs/ (see tail in the error above)`
  );
}

export function withCode(err: Error, code: string): Error {
  (err as Error & { code?: string }).code = code;
  return err;
}

async function ensureSeeded(
  root: string,
  home: string,
  collection: string,
  profile: string,
  outDir: string,
): Promise<void> {
  const srcScenes = join(assetsDir(), 'obs', 'scenes');
  const srcProfiles = join(assetsDir(), 'obs', 'profiles');
  const dstBase = join(home, 'config/obs-studio/basic');
  try {
    await mkdir(join(dstBase, 'scenes'), { recursive: true });
    await mkdir(join(dstBase, 'profiles', profile), { recursive: true });
    await cp(srcScenes, join(dstBase, 'scenes'), { recursive: true, force: true }).catch(() => undefined);
    const profileSrc = join(srcProfiles, profile);
    try {
      await stat(profileSrc);
      await cp(profileSrc, join(dstBase, 'profiles', profile), { recursive: true, force: true }).catch(
        () => undefined,
      );
    } catch {
      const entries = await readdir(srcProfiles).catch(() => [] as string[]);
      if (entries[0]) {
        await cp(join(srcProfiles, entries[0]!), join(dstBase, 'profiles', profile), {
          recursive: true,
          force: true,
        }).catch(() => undefined);
      }
    }
    const dstScene = join(dstBase, 'scenes', `${collection}.json`);
    try {
      await stat(dstScene);
    } catch {
      const seeded = await readdir(join(dstBase, 'scenes')).catch(() => [] as string[]);
      const first = seeded.find((f) => f.endsWith('.json'));
      if (first) {
        const raw = await readFile(join(dstBase, 'scenes', first), 'utf8').catch(() => null);
        if (raw) await open(dstScene, 'w').then((h) => h.writeFile(raw).finally(() => h.close())).catch(() => undefined);
      }
    }
    await ensureRecordingPath(root, home, profile, outDir);
  } catch (err) {
    console.log(`[obs:managed] seed skipped: ${(err as Error).message}`);
  }
}

async function hasNvencSupport(home: string): Promise<boolean> {
  if (process.platform !== 'win32') return false;
  const tester = join(home, 'bin/64bit/obs-nvenc-test.exe');
  try {
    await stat(tester);
  } catch {
    return false;
  }
  try {
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const run = promisify(execFile);
    await run(tester, [], { timeout: 15000 });
    return true;
  } catch {
    return false;
  }
}

async function ensureRecordingPath(root: string, home: string, profile: string, outDir: string): Promise<void> {
  const abs = resolve(root, outDir);
  await mkdir(abs, { recursive: true }).catch(() => undefined);
  if (process.platform !== 'win32') return;
  const ini = join(home, 'config/obs-studio/basic/profiles', profile, 'basic.ini');
  try {
    const raw = await readFile(ini, 'utf8');
    const winPath = abs.replaceAll('/', '\\');
    let patched = raw.replace(/^RecFilePath=.*$/gm, `RecFilePath=${winPath}`);
    if (/^RecEncoder=nvenc$/m.test(patched)) {
      if (await hasNvencSupport(home)) {
        console.log('[obs:managed] encoder=nvenc (NVENC present)');
      } else {
        patched = patched.replace(/^RecEncoder=nvenc$/gm, 'RecEncoder=x264');
        console.log('[obs:managed] NVENC missing (obs-nvenc-test failed), encoder forced to x264');
      }
    }
    if (patched !== raw) {
      await writeFile(ini, patched);
      console.log(`[obs:managed] recording path -> ${abs}`);
    }
  } catch {
    console.log('[obs:managed] recording-path patch skipped (profile ini not yet present)');
  }
}

export function warnIfNotElevated(): void {
  if (process.platform !== 'win32') return;
  try {
    void import('node:child_process').then(({ execFileSync }) => {
      try {
        execFileSync('net', ['session'], { stdio: 'ignore' });
      } catch {
        console.warn(
          '[obs:managed] OBS is not running as admin, so game capture may fail and window/display capture is used instead. Turn on game capture in Settings (or run the CLI via scripts/run-admin.ps1)',
        );
      }
    });
  } catch {
    /* noop */
  }
}

async function ensureWsConfig(home: string, port: number, password: string): Promise<void> {
  const dir = join(home, 'config/obs-studio/plugin_config/obs-websocket');
  const file = join(dir, 'config.json');
  try {
    await mkdir(dir, { recursive: true });
    let cfg: Record<string, unknown> = {};
    try {
      const raw = await readFile(file, 'utf8');
      cfg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      cfg = {};
    }
    cfg = {
      ...cfg,
      server_enabled: true,
      server_port: port,
      server_password: password,
      auth_required: true,
    };
    await writeFile(file, JSON.stringify(cfg, null, 2));
    console.log(`[obs:managed] websocket config -> ${file} (port=${port}, auth on)`);
  } catch (err) {
    console.warn(`[obs:managed] websocket config write failed (continuing, CLI overrides apply): ${(err as Error).message}`);
  }
}

function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolveFree) => {
    const srv = createServer();
    srv.once('error', () => resolveFree(false));
    srv.listen(port, '127.0.0.1', () => {
      srv.close(() => resolveFree(true));
    });
  });
}

export async function pickPort(requested: number): Promise<{ port: number; bumped: boolean }> {
  const start = requested === 0 ? 4455 : requested;
  for (let p = start; p < start + 50; p++) {
    if (await isPortFree(p)) return { port: p, bumped: p !== requested };
  }
  return { port: requested, bumped: false };
}

function probeTcp(port: number): Promise<boolean> {
  return new Promise((resolveReady) => {
    const sock = createConnection({ host: '127.0.0.1', port }, () => {
      sock.destroy();
      resolveReady(true);
    });
    sock.once('error', () => {
      sock.destroy();
      resolveReady(false);
    });
    sock.setTimeout(500, () => {
      sock.destroy();
      resolveReady(false);
    });
  });
}

async function logTail(path: string, lines = 20): Promise<string> {
  const raw = await readFile(path, 'utf8').catch(() => '');
  if (!raw) return '';
  return raw.split('\n').slice(-lines).join('\n');
}

async function sessionLogTail(home: string, lines = 40): Promise<string> {
  const dir = join(home, 'config/obs-studio/logs');
  const entries = await readdir(dir).catch(() => [] as string[]);
  const logs = entries.filter((f) => f.endsWith('.txt'));
  if (!logs.length) return '';
  const withTime = await Promise.all(
    logs.map(async (f) => ({ f, mtime: (await stat(join(dir, f)).catch(() => null))?.mtimeMs ?? 0 })),
  );
  withTime.sort((a, b) => b.mtime - a.mtime);
  const newest = withTime[0]!.f;
  const raw = await readFile(join(dir, newest), 'utf8').catch(() => '');
  if (!raw) return '';
  const interesting = raw
    .split('\n')
    .filter((l) => /websocket|obs-websocket|server started|bind|listen|error|fail/i.test(l));
  const tail = (interesting.length ? interesting : raw.split('\n')).slice(-lines).join('\n');
  return `session log ${newest}:\n${tail}`;
}

async function killChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode) return;
  await new Promise<void>((r) => {
    const t = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* noop */
      }
      r();
    }, 3000);
    child.once('exit', () => {
      clearTimeout(t);
      r();
    });
    try {
      child.kill();
    } catch {
      clearTimeout(t);
      r();
    }
  });
}

async function waitForWsPort(
  home: string,
  port: number,
  child: ChildProcess,
  logPath: string,
  timeoutMs = 90000,
): Promise<void> {
  const start = Date.now();
  const exitedState: { value: { code: number | null; signal: string | null } | null } = { value: null };
  child.once('exit', (code, signal) => {
    exitedState.value = { code, signal };
  });
  while (Date.now() - start < timeoutMs) {
    if (child.exitCode !== null || child.signalCode || exitedState.value) {
      const tail = await logTail(logPath);
      const session = await sessionLogTail(home);
      const code = child.exitCode ?? exitedState.value?.code;
      const signal = child.signalCode ?? exitedState.value?.signal;
      throw withCode(
        new Error(
          `managed OBS exited early (code=${code} signal=${signal}). Log: ${logPath}${tail ? `\n--- stdout tail ---\n${tail}` : ''}${session ? `\n--- ${session}` : ''}`,
        ),
        OBS_WS_TIMEOUT,
      );
    }
    if (await probeTcp(port)) {
      console.log('[obs:managed] ws port open, waiting for OBS ready (207 retries handled by client)...');
      return;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  const tail = await logTail(logPath);
  const session = await sessionLogTail(home);
  await killChild(child);
  throw withCode(
    new Error(
      `managed OBS WebSocket not ready on 127.0.0.1:${port} after ${timeoutMs}ms (orphan pid=${child.pid} killed). Log: ${logPath}${tail ? `\n--- stdout tail ---\n${tail}` : ''}${session ? `\n--- ${session}` : ''}`,
    ),
    OBS_WS_TIMEOUT,
  );
}

const PID_FILE = 'managed.pid';

/**
 * If the app crashed, the OBS it started may still be running (and holding the
 * port). Its pid was saved next to it; kill it if that pid is still an OBS.
 */
async function killLeftoverObs(home: string): Promise<void> {
  const file = join(home, PID_FILE);
  const raw = await readFile(file, 'utf8').catch(() => null);
  if (raw === null) return;
  await rm(file, { force: true });
  const pid = Number(raw.trim());
  if (!Number.isInteger(pid) || pid <= 0 || process.platform !== 'win32') return;
  const run = promisify(execFile);
  // Pids get reused: only touch it if it is still an obs64.exe.
  const { stdout } = await run('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true }).catch(
    () => ({ stdout: '' }),
  );
  if (!/^"obs64\.exe"/im.test(stdout)) return;
  console.log(`[obs:managed] stopping OBS left over from a previous run (pid ${pid})`);
  await run('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }).catch(() => undefined);
}

// Point the display-capture fallback at a monitor that exists on *this*
// machine. Ids come from OBS itself (see ./monitor.ts) — never hardcoded.
async function selectMonitor(url: string, password: string, requested: number): Promise<void> {
  const ws = new OBSWebSocket();
  try {
    await ws.connect(url, password, { rpcVersion: 1 });
    // The WebSocket opens before OBS has loaded its scenes: wait for it.
    const { propertyItems } = (await withNotReadyRetry('monitor list', () =>
      ws.call('GetInputPropertiesListPropertyItems', {
        inputName: DISPLAY_FALLBACK_INPUT,
        propertyName: 'monitor_id',
      }),
    )) as unknown as { propertyItems: MonitorItem[] };
    const items = propertyItems ?? [];
    console.log(
      `[obs:managed] monitors: ${items.map((m, i) => `#${i} ${m.itemName}`).join(', ') || '(none reported)'}`,
    );
    if (requested >= items.length) {
      console.warn(`[obs:managed] monitor #${requested} not in list, using primary (see list above)`);
    }
    const pick = pickMonitor(items, requested);
    if (!pick) {
      console.log('[obs:managed] no usable monitor reported, keeping OBS default');
      return;
    }
    await ws.call('SetInputSettings', {
      inputName: DISPLAY_FALLBACK_INPUT,
      inputSettings: { monitor_id: pick.itemValue },
    });
    console.log(`[obs:managed] display fallback -> ${pick.itemName}`);
  } finally {
    await ws.disconnect().catch(() => undefined);
  }
}

export async function startManagedObs(opts: ManagedObsOptions): Promise<ManagedObsHandle> {
  const root = repoRoot();
  const home = opts.obsDir ?? vendorObsDir();
  const exe = await resolveObsExe(opts.exePath, opts.obsDir);
  if (!exe) {
    throw withCode(new Error(missingExeHint()), OBS_EXE_MISSING);
  }
  await killLeftoverObs(home);
  const { port, bumped } = await pickPort(opts.port);
  if (bumped) {
    console.log(`[obs:managed] port ${opts.port} busy (another OBS?), using ${port} instead`);
  }
  await ensureSeeded(root, home, opts.collection, opts.profile, opts.outDir);
  warnIfNotElevated();
  const password = opts.password ?? defaultPassword();
  await ensureWsConfig(home, port, password);
  const url = `ws://127.0.0.1:${port}`;
  const args = [
    '--portable',
    ...(opts.visible ? [] : ['--minimize-to-tray']),
    '--disable-updater',
    '--disable-shutdown-check',
    '--multi',
    '--collection',
    opts.collection,
    '--profile',
    opts.profile,
    '--scene',
    opts.scene,
    '--websocket_port',
    String(port),
    '--websocket_password',
    password,
  ];
  console.log(`[obs:managed] spawning ${exe} ${args.map((a) => (a === password ? '****' : a)).join(' ')}`);
  const logPath = join(home, 'obs-managed.log');
  const logFd = await open(logPath, 'a').catch(() => null);
  const child = spawn(exe, args, {
    // OBS resolves data/ relative to its working directory (locale, modules);
    // launching from anywhere else breaks with "Failed to find locale/en-US.ini".
    cwd: dirname(exe),
    stdio: logFd ? ['ignore', logFd.fd, logFd.fd] : 'ignore',
    detached: false,
    windowsHide: true,
  });
  try {
    await new Promise<void>((resolveReady, reject) => {
      const timer = setTimeout(() => reject(new Error('managed OBS spawn timeout')), 5000);
      child.once('error', (err) => {
        clearTimeout(timer);
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          reject(withCode(new Error(`cannot execute "${exe}" (ENOENT). ${missingExeHint()}`), OBS_EXE_MISSING));
        } else {
          reject(err);
        }
      });
      child.once('spawn', () => {
        clearTimeout(timer);
        resolveReady();
      });
      if (child.pid) {
        clearTimeout(timer);
        resolveReady();
      }
    });
  } finally {
    // The child holds its own duplicated handle; keeping ours open only
    // triggers GC FileHandle warnings (DEP0137).
    await logFd?.close().catch(() => undefined);
  }
  console.log(`[obs:managed] pid=${child.pid} ws=${url} (${opts.visible ? 'visible' : 'hidden'}, portable)`);
  console.log(`[obs:managed] log -> ${logPath}`);
  const pidFile = join(home, PID_FILE);
  if (child.pid) await writeFile(pidFile, String(child.pid)).catch(() => undefined);
  await waitForWsPort(home, port, child, logPath);
  await selectMonitor(url, password, opts.monitor ?? -1).catch((err: Error) => {
    console.warn(`[obs:managed] monitor select skipped: ${err.message}`);
  });
  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    await new Promise<void>((r) => {
      if (child.exitCode !== null || child.signalCode) return r();
      const t = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          /* noop */
        }
        r();
      }, 5000);
      child.once('exit', () => {
        clearTimeout(t);
        r();
      });
      try {
        child.kill();
      } catch {
        clearTimeout(t);
        r();
      }
    });
    await rm(pidFile, { force: true });
    console.log('[obs:managed] stopped');
  };
  return { pid: child.pid, elevated: false, url, password, logPath, stop };
}

/**
 * Seeds an OBS folder with our scenes, profile and WebSocket settings without
 * starting it: game-capture setup copies the result into Program Files.
 */
export async function prepareObsHome(
  home: string,
  opts: Pick<ManagedObsOptions, 'collection' | 'profile' | 'outDir'> & { port: number; password: string },
): Promise<void> {
  await ensureSeeded(repoRoot(), home, opts.collection, opts.profile, opts.outDir);
  await ensureWsConfig(home, opts.port, opts.password);
}

/** Starts the admin OBS through the game-capture task (no prompt). */
export async function startElevatedObs(task: ElevatedTask, opts: { monitor?: number }): Promise<ManagedObsHandle> {
  // OBS lives in <home>/bin/64bit/obs64.exe.
  const home = dirname(dirname(dirname(task.exe)));
  // Whatever an earlier run left behind (e.g. the app crashed) holds the port.
  await endTask();
  for (let i = 0; i < 12 && !(await isPortFree(task.port)); i++) await new Promise((r) => setTimeout(r, 250));
  if (!(await isPortFree(task.port))) {
    throw withCode(
      new Error(
        `Port ${task.port}, which game capture was set up with, is in use by another program. ` +
          'Close it, or turn game capture off and on again in Settings to pick a new port.',
      ),
      OBS_WS_TIMEOUT,
    );
  }
  console.log(`[obs:elevated] starting OBS as admin (task) from ${home}`);
  await runTask();
  const url = `ws://127.0.0.1:${task.port}`;
  const timeoutMs = 90_000;
  const start = Date.now();
  while (!(await probeTcp(task.port))) {
    if (Date.now() - start > timeoutMs) {
      const session = await sessionLogTail(home);
      await endTask();
      throw withCode(
        new Error(`admin OBS WebSocket not ready on ${url} after ${timeoutMs / 1000}s${session ? `\n--- ${session}` : ''}`),
        OBS_WS_TIMEOUT,
      );
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  console.log(`[obs:elevated] ws=${url}`);
  await selectMonitor(url, task.password, opts.monitor ?? -1).catch((err: Error) => {
    console.warn(`[obs:elevated] monitor select skipped: ${err.message}`);
  });
  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    await endTask();
    console.log('[obs:elevated] stopped');
  };
  const logPath = join(home, 'config/obs-studio/logs');
  return { pid: undefined, elevated: true, url, password: task.password, logPath, stop };
}
