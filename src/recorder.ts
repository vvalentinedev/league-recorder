import { rename, stat } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import type { IObsClient } from './obs/client.js';
import type { LoLPoller } from './lol/poller.js';
import type { GameInfo, LoLEvent, Marker } from './lol/types.js';
import { resultFromGameEnd } from './lol/match-info.js';
import { appendEvent, appendMarker, createSession, finalizeSession, setSessionGame, type Session } from './store.js';

export interface RecorderOptions {
  outDir: string;
  stopDelaySec: number;
  /** Called after a session folder is created or finalized. */
  onSessionChanged?: (id: string, change: 'created' | 'finalized') => void;
  /** Asked before each recording starts (e.g. disk space); false skips this match. */
  canStart?: () => Promise<boolean>;
}

export class Recorder {
  private session: Session | null = null;
  private recording = false;
  private starting = false;
  private pendingStop = false;
  private pendingMarkers: Marker[] = [];
  private pendingEvents: LoLEvent[] = [];
  /** The current game's info, kept until a session exists to record it in. */
  private gameInfo: GameInfo | null = null;

  constructor(
    private poller: LoLPoller,
    private obs: IObsClient,
    private opts: RecorderOptions,
  ) {}

  /** Id of the session folder being written, if any. */
  currentSessionId(): string | null {
    return this.session?.id ?? null;
  }

  attach(): void {
    this.poller.on('phase', async (inGame) => {
      console.log(`[recorder] LoL phase: ${inGame ? 'IN GAME' : 'NOT IN GAME'}`);
      if (inGame) {
        await this.startRecording('auto: game detected');
      } else {
        await this.stopRecording('auto: client closed');
      }
    });
    this.poller.on('game-start', async () => {
      console.log('[recorder] GameStart detected');
      await this.startRecording('auto: GameStart');
    });
    this.poller.on('marker', async (marker) => {
      console.log(`[recorder] marker #${marker.seq} @${Math.floor(marker.gameTime)}s ${marker.type}: ${marker.summary}`);
      if (this.session) {
        await appendMarker(this.session, marker);
      } else if (this.starting) {
        this.pendingMarkers.push(marker);
      } else {
        console.log('[recorder] no active session, marker dropped (not recording)');
      }
    });
    this.poller.on('event', async (event) => {
      const result = resultFromGameEnd(event, this.gameInfo?.gameMode);
      if (result) await this.updateGame({ result, resultSource: 'live' });
      if (this.session) await appendEvent(this.session, event).catch(logStoreError);
      else if (this.starting) this.pendingEvents.push(event);
    });
    this.poller.on('game-info', (info) => this.updateGame(info));
    this.poller.on('game-end', async () => {
      console.log('[recorder] GameEnd detected, stopping immediately...');
      await this.stopRecording('auto: GameEnd');
    });
  }

  private async updateGame(update: GameInfo): Promise<void> {
    this.gameInfo = { ...this.gameInfo, ...update };
    if (this.session) await setSessionGame(this.session, update).catch(logStoreError);
  }

  private async startRecording(reason: string): Promise<void> {
    if (this.recording || this.starting) {
      console.log('[recorder] already recording');
      return;
    }
    this.starting = true;
    this.pendingStop = false;
    try {
      if (this.opts.canStart && !(await this.opts.canStart())) {
        console.warn(`[recorder] not recording this match (${reason}): start refused`);
        this.pendingMarkers = [];
        this.pendingEvents = [];
        return;
      }
      const recordDir = resolve(this.opts.outDir);
      await this.obs.setRecordDirectory(recordDir).catch((err: Error) => {
        console.warn(`[recorder] SetRecordDirectory failed (continuing): ${err.message}`);
      });
      await this.obs.startRecord();
      this.recording = true;
      this.session = await createSession(this.opts.outDir);
      if (this.gameInfo) await setSessionGame(this.session, this.gameInfo).catch(logStoreError);
      for (const e of this.pendingEvents) await appendEvent(this.session, e).catch(logStoreError);
      this.pendingEvents = [];
      for (const m of this.pendingMarkers) await appendMarker(this.session, m);
      if (this.pendingMarkers.length) console.log(`[recorder] flushed ${this.pendingMarkers.length} buffered marker(s)`);
      this.pendingMarkers = [];
      console.log(`[recorder] ● recording started (${reason})`);
      this.opts.onSessionChanged?.(this.session.id, 'created');
    } catch (err) {
      console.error(`[recorder] StartRecord failed: ${(err as Error).message}`);
    } finally {
      this.starting = false;
      if (this.pendingStop) {
        this.pendingStop = false;
        await this.stopRecording('auto: deferred stop');
      }
    }
  }

  private async stopRecording(reason: string): Promise<void> {
    if (this.starting) {
      this.pendingStop = true;
      console.log(`[recorder] stop requested while starting, will stop after start (${reason})`);
      return;
    }
    if (!this.recording) return;
    let videoFile: string | undefined;
    try {
      const outputPath = await this.obs.stopRecord();
      if (outputPath && this.session) {
        videoFile = await collectSessionVideo(outputPath, this.session.dir);
      } else if (outputPath) {
        console.log(`[recorder] video kept at ${outputPath} (no session)`);
      }
    } catch (err) {
      console.error(`[recorder] StopRecord failed: ${(err as Error).message}`);
    } finally {
      this.recording = false;
      if (this.session) {
        await finalizeSession(this.session, {
          endedAt: new Date().toISOString(),
          markerCount: this.session.markers.length,
          videoFile,
        });
        const id = this.session.id;
        this.session = null;
        this.gameInfo = null;
        this.opts.onSessionChanged?.(id, 'finalized');
      }
      console.log(`[recorder] ■ recording stopped (${reason})`);
    }
  }

  /** Stop the current recording now (e.g. the disk is nearly full); watching continues. */
  async stopNow(reason: string): Promise<void> {
    await this.stopRecording(reason);
  }

  async shutdown(): Promise<void> {
    await this.stopRecording('shutdown');
    const deadline = Date.now() + 20000;
    while ((this.starting || this.recording) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
  }
}

async function waitForStableFile(path: string, timeoutMs = 15000): Promise<boolean> {
  const start = Date.now();
  let lastSize = -1;
  let stablePolls = 0;
  for (;;) {
    const st = await stat(path).catch(() => null);
    if (st) {
      if (st.size === lastSize && st.size > 0) {
        stablePolls += 1;
        if (stablePolls >= 2) return true;
      } else {
        stablePolls = 0;
        lastSize = st.size;
      }
    }
    if (Date.now() - start > timeoutMs) return st !== null;
    await new Promise((r) => setTimeout(r, 500));
  }
}

async function collectSessionVideo(outputPath: string, sessionDir: string): Promise<string | undefined> {
  const ready = await waitForStableFile(outputPath);
  if (!ready) {
    console.warn(`[recorder] video file never appeared, kept at ${outputPath}`);
    return undefined;
  }
  const dest = join(sessionDir, `video${extname(outputPath) || '.mkv'}`);
  try {
    await renameWhenFree(outputPath, dest);
    console.log(`[recorder] video -> ${dest}`);
    return dest;
  } catch (err) {
    console.warn(`[recorder] video move failed (kept at ${outputPath}): ${(err as Error).message}`);
    return outputPath;
  }
}

const LOCKED = new Set(['EBUSY', 'EPERM', 'EACCES']);

/** OBS may still hold the file for a moment after its size settles (Windows: EBUSY). */
async function renameWhenFree(from: string, to: string, timeoutMs = 30000): Promise<void> {
  const start = Date.now();
  for (;;) {
    try {
      await rename(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      if (!LOCKED.has(code) || Date.now() - start > timeoutMs) throw err;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

function logStoreError(err: Error): void {
  console.error(`[recorder] could not save game data: ${err.message}`);
}
