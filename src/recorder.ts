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
  private starting = false;
  private pendingStop = false;
  private pendingMarkers: import('./lol/types.js').Marker[] = [];

  constructor(
    private poller: LoLPoller,
    private obs: IObsClient,
    private opts: RecorderOptions,
  ) {}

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
    this.poller.on('game-end', async () => {
      console.log('[recorder] GameEnd detected, stopping immediately...');
      await this.stopRecording('auto: GameEnd');
    });
  }

  private async startRecording(reason: string): Promise<void> {
    if (this.recording || this.starting) {
      console.log('[recorder] already recording');
      return;
    }
    this.starting = true;
    this.pendingStop = false;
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
    await this.stopRecording('shutdown');
    const deadline = Date.now() + 5000;
    while ((this.starting || this.recording) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
  }
}
