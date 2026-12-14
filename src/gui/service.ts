import { EventEmitter } from 'node:events';
import { LoLClient } from '../lol/client.js';
import { LoLPoller } from '../lol/poller.js';
import type { Marker } from '../lol/types.js';
import { createObsClient, type IObsClient } from '../obs/client.js';
import {
  OBS_EXE_MISSING,
  OBS_WS_TIMEOUT,
  startElevatedObs,
  startManagedObs,
  wsTimeoutHint,
  type ManagedObsHandle,
} from '../obs/manager.js';
import type { ElevatedTask } from '../obs/elevated.js';
import { Recorder } from '../recorder.js';
import type { AppConfig } from '../config.js';
import type { LibraryChange, ServiceGuiEvent, ServiceState } from './protocol.js';

export type { ServiceGuiEvent, ServiceState };

interface InternalHandles {
  poller: LoLPoller;
  obs: IObsClient;
  recorder: Recorder;
  managed: ManagedObsHandle | null;
  config: AppConfig;
  obsTimer: NodeJS.Timeout | null;
}

function now(): string {
  return new Date().toISOString();
}

export class BackendService extends EventEmitter {
  private h: InternalHandles | null = null;
  private state: ServiceState = {
    running: false,
    obsConnected: false,
    obsMode: 'none',
    inGame: false,
    recording: false,
    sessionId: null,
    lolUrl: '',
    lastError: null,
    elevatedNote: null,
  };
  private logBuf: ServiceGuiEvent[] = [];
  private markers: Marker[] = [];
  private startGuard: (() => Promise<boolean>) | null = null;

  /** Asked before each recording starts; false skips the match (see Recorder.canStart). */
  setStartGuard(fn: () => Promise<boolean>): void {
    this.startGuard = fn;
  }

  /** Show an error that happened outside the service (e.g. OBS setup) in the status. */
  reportError(message: string): void {
    this.setState({ lastError: message });
  }

  /** Stop the current recording but keep watching. */
  async stopRecording(reason: string): Promise<void> {
    await this.h?.recorder.stopNow(reason);
  }

  onEvent(listener: (e: ServiceGuiEvent) => void): this {
    return super.on('event', listener);
  }

  emitEvent(e: ServiceGuiEvent): void {
    this.logBuf.push(e);
    if (this.logBuf.length > 400) this.logBuf.splice(0, this.logBuf.length - 400);
    this.emit('event', e);
  }

  getState(): ServiceState {
    return { ...this.state };
  }

  getLogs(): ServiceGuiEvent[] {
    return [...this.logBuf];
  }

  getMarkers(): Marker[] {
    return [...this.markers];
  }

  /** The session folder the recorder is writing, if any (not state.sessionId, which is only a label). */
  activeSessionId(): string | null {
    return this.h?.recorder.currentSessionId() ?? null;
  }

  isRunning(): boolean {
    return this.h !== null;
  }

  private setState(patch: Partial<ServiceState>): void {
    this.state = { ...this.state, ...patch };
    this.emitEvent({ kind: 'state', message: 'state', at: now(), data: this.getState() });
  }

  /**
   * `obsDir`: where the managed OBS lives (the installed app's data folder).
   * `elevated`: the game-capture task; OBS then runs as admin from Program Files.
   */
  async start(config: AppConfig, launch: { obsDir?: string; elevated?: ElevatedTask | null } = {}): Promise<void> {
    const { obsDir, elevated } = launch;
    if (this.h) return;
    this.markers = [];
    this.setState({
      running: false,
      obsConnected: false,
      obsMode: config.mockObs ? 'mock' : 'managed',
      inGame: false,
      recording: false,
      sessionId: null,
      lolUrl: config.lolBaseUrl,
      lastError: null,
      elevatedNote: process.platform === 'win32' && !elevated && !config.mockObs ? await checkElevated() : null,
    });
    this.emitEvent({ kind: 'log', message: `starting watcher (LoL ${config.lolBaseUrl})`, at: now() });

    const lol = new LoLClient(config.lolBaseUrl);
    const poller = new LoLPoller(lol, {
      inGamePollMs: config.inGamePollMs,
      outOfGamePollMs: config.outOfGamePollMs,
    });
    const obs = createObsClient({ url: '', mock: config.mockObs });
    let managed: ManagedObsHandle | null = null;

    if (!config.mockObs) {
      try {
        managed = elevated
          ? await startElevatedObs(elevated, { monitor: config.obsMonitor })
          : await startManagedObs({
              exePath: config.obsExe,
              port: config.obsPort,
              collection: config.obsCollection,
              profile: config.obsProfile,
              scene: config.obsScene,
              outDir: config.outDir,
              visible: config.obsVisible,
              monitor: config.obsMonitor,
              obsDir,
            });
        obs.configure(managed.url, managed.password);
        this.emitEvent({ kind: 'log', message: managed.elevated ? '[obs] OBS is running as admin (game capture on)' : `[obs:managed] pid=${managed.pid}`, at: now() });
      } catch (err) {
        const code = (err as Error & { code?: string }).code;
        let hint = (err as Error).message;
        let short = (err as Error).message;
        if (code === OBS_EXE_MISSING) {
          short = 'OBS is not installed — watcher not started.';
          hint =
            `OBS not found${obsDir ? ` in ${obsDir}` : ''}. Start watching again to install it.\n` +
            'For testing without OBS, enable "Mock OBS" in Settings.';
        }
        if (code === OBS_WS_TIMEOUT) hint += `\n${wsTimeoutHint(config.obsPort)}`;
        this.setState({ lastError: short });
        this.emitEvent({ kind: 'error', message: hint, at: now() });
        await managed?.stop().catch(() => undefined);
        throw new Error(short, { cause: err });
      }
    }

    const recorder = new Recorder(poller, obs, {
      outDir: config.outDir,
      stopDelaySec: config.stopDelaySec,
      onSessionChanged: (id, change) =>
        this.emitEvent({
          kind: 'library',
          message: `session ${id} ${change}`,
          at: now(),
          data: { ids: [id], change } satisfies LibraryChange,
        }),
      canStart: () => this.startGuard?.() ?? Promise.resolve(true),
    });
    this.h = { poller, obs, recorder, managed, config, obsTimer: null };

    try {
      await obs.connect();
    } catch (err) {
      const msg = `[obs] connect failed: ${(err as Error).message}`;
      this.setState({ lastError: msg });
      this.emitEvent({ kind: 'error', message: msg, at: now() });
      await managed?.stop().catch(() => undefined);
      this.h = null;
      throw new Error(msg, { cause: err });
    }
    this.setState({ obsConnected: true });
    this.emitEvent({ kind: 'log', message: '[obs] connected', at: now() });

    poller.on('phase', (inGame) => {
      this.emitEvent({ kind: 'phase', message: inGame ? 'IN GAME' : 'NOT IN GAME', at: now(), data: { inGame } });
      this.setState({ inGame });
      if (inGame) this.setState({ recording: true });
      else this.setState({ recording: false, sessionId: null });
    });
    poller.on('game-start', () => {
      this.emitEvent({ kind: 'game-start', message: 'GameStart detected', at: now() });
      this.setState({ recording: true, sessionId: sid() });
    });
    poller.on('marker', (marker) => {
      this.markers.push(marker);
      if (this.markers.length > 200) this.markers.splice(0, this.markers.length - 200);
      this.emitEvent({
        kind: 'marker',
        message: `#${marker.seq} @${Math.floor(marker.gameTime)}s ${marker.type}: ${marker.summary}`,
        at: now(),
        data: marker,
      });
    });
    poller.on('game-end', () => {
      this.emitEvent({ kind: 'game-end', message: 'GameEnd detected', at: now() });
      this.setState({ recording: false, sessionId: null });
    });

    recorder.attach();
    poller.start();
    this.setState({ running: true });
    this.emitEvent({ kind: 'log', message: 'watching for League matches...', at: now() });

    let captureSyncFailed = false;
    const syncCapture = () =>
      obs.syncCapture().catch((err: Error) => {
        if (!captureSyncFailed) console.warn(`[obs] capture sync failed: ${err.message}`);
        captureSyncFailed = true;
      });
    void syncCapture();

    // Light OBS recording-state poll so tray can reflect reality, and the
    // capture kept in step with whether the game is hooked.
    const timer = setInterval(() => {
      void syncCapture();
      void obs
        .isRecording()
        .then((active) => {
          if (active !== this.state.recording) this.setState({ recording: active });
        })
        .catch(() => undefined);
    }, 3000);
    timer.unref?.();
    this.h.obsTimer = timer;
  }

  async stop(): Promise<void> {
    const h = this.h;
    this.h = null;
    if (!h) {
      this.setState({ running: false, inGame: false, recording: false, sessionId: null });
      return;
    }
    if (h.obsTimer) clearInterval(h.obsTimer);
    this.emitEvent({ kind: 'log', message: 'stopping watcher...', at: now() });
    h.poller.stop();
    await h.recorder.shutdown().catch(() => undefined);
    await h.obs.disconnect().catch(() => undefined);
    await h.managed?.stop().catch(() => undefined);
    this.setState({
      running: false,
      obsConnected: false,
      inGame: false,
      recording: false,
      sessionId: null,
    });
    this.emitEvent({ kind: 'log', message: 'watcher stopped', at: now() });
  }
}

function sid(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

async function checkElevated(): Promise<string | null> {
  try {
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    await promisify(execFile)('net', ['session']);
    return null;
  } catch {
    return 'Game capture is off: OBS records the League window or the screen instead, which can come out black. Turn on game capture in Settings.';
  }
}
