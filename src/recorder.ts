import type { IObsClient } from './obs/client.js';
import type { LoLPoller } from './lol/poller.js';
import { appendMarker, createSession, finalizeSession, type Session } from './store.js';

export interface RecorderOptions {
  outDir: string;
  stopDelaySec: number;
}

export class Recorder {
  private session: Session | null = null;
  private recording = false;
  private stopTimer: NodeJS.Timeout | null = null;
  private starting = false;
  private pendingMarkers: import('./lol/types.js').Marker[] = [];

  constructor(
    private poller: LoLPoller,
    private obs: IObsClient,
    private opts: RecorderOptions,
  ) {}

  attach(): void {
    this.poller.on('phase', (inGame) => {
      console.log(`[recorder] LoL phase: ${inGame ? 'IN GAME' : 'NOT IN GAME'}`);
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
    this.poller.on('game-end', async () => {
      console.log(`[recorder] GameEnd detected, stopping in ${this.opts.stopDelaySec}s...`);
      if (this.stopTimer) clearTimeout(this.stopTimer);
      this.stopTimer = setTimeout(() => void this.stopRecording('auto: GameEnd'), this.opts.stopDelaySec * 1000);
    });
  }

  private async startRecording(reason: string): Promise<void> {
    if (this.stopTimer) {
      clearTimeout(this.stopTimer);
      this.stopTimer = null;
    }
    if (this.recording || this.starting) {
      console.log('[recorder] already recording');
      return;
    }
    this.starting = true;
    try {
      await this.obs.startRecord();
      this.recording = true;
      this.session = await createSession(this.opts.outDir);
      for (const m of this.pendingMarkers) await appendMarker(this.session, m);
      if (this.pendingMarkers.length) console.log(`[recorder] flushed ${this.pendingMarkers.length} buffered marker(s)`);
      this.pendingMarkers = [];
      console.log(`[recorder] ● recording started (${reason})`);
    } catch (err) {
      console.error(`[recorder] StartRecord failed: ${(err as Error).message}`);
    } finally {
      this.starting = false;
    }
  }

  private async stopRecording(reason: string): Promise<void> {
    if (!this.recording) return;
    try {
      await this.obs.stopRecord();
    } catch (err) {
      console.error(`[recorder] StopRecord failed: ${(err as Error).message}`);
    } finally {
      this.recording = false;
      if (this.session) {
        await finalizeSession(this.session, {
          endedAt: new Date().toISOString(),
          markerCount: this.session.markers.length,
        });
        this.session = null;
      }
      console.log(`[recorder] ■ recording stopped (${reason})`);
    }
  }

  async shutdown(): Promise<void> {
    if (this.stopTimer) clearTimeout(this.stopTimer);
    if (this.recording) await this.stopRecording('shutdown');
  }
}
