import { EventEmitter } from 'node:events';
import { LoLCertificateError, LoLClient, LoLNotInGameError } from './client.js';
import { summarizeEvent, toHighlightType, type LoLEvent, type Marker } from './types.js';

export interface PollerOptions {
  inGamePollMs: number;
  outOfGamePollMs: number;
}

export interface PollerEvents {
  'game-start': (info: { gameTime: number }) => void;
  'game-end': (info: { gameTime: number }) => void;
  marker: (marker: Marker, raw: LoLEvent) => void;
  'phase': (inGame: boolean) => void;
}

export class LoLPoller extends EventEmitter {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private inGame = false;
  private lastEventId = 0;
  private markerSeq = 0;
  private seenGameStart = false;
  private certErrorLogged = false;

  constructor(
    private lol: LoLClient,
    private opts: PollerOptions,
  ) {
    super();
  }

  on<K extends keyof PollerEvents>(event: K, listener: PollerEvents[K]): this {
    return super.on(event, listener);
  }

  emit<K extends keyof PollerEvents>(event: K, ...args: Parameters<PollerEvents[K]>): boolean {
    return super.emit(event, ...args);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    void this.tick();
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(ms: number): void {
    if (!this.running) return;
    this.timer = setTimeout(() => void this.tick(), ms);
  }

  private async tick(): Promise<void> {
    try {
      const stats = await this.lol.getGameStats().catch((err: unknown) => {
        // Connection refused etc. just means "no game". A certificate rejection
        // would silently disable recording forever, so surface it (once).
        if (err instanceof LoLCertificateError && !this.certErrorLogged) {
          this.certErrorLogged = true;
          console.error(`[lol] ${err.message}`);
        }
        return null;
      });
      const nowInGame = stats !== null;
      if (nowInGame !== this.inGame) {
        this.inGame = nowInGame;
        this.emit('phase', nowInGame);
        if (!nowInGame) {
          this.seenGameStart = false;
          this.lastEventId = 0;
        }
      }

      if (!nowInGame || !stats) {
        this.schedule(this.opts.outOfGamePollMs);
        return;
      }

      let events: LoLEvent[] = [];
      try {
        events = await this.lol.getEvents(this.lastEventId);
      } catch (err) {
        if (err instanceof LoLNotInGameError) {
          this.schedule(this.opts.outOfGamePollMs);
          return;
        }
        throw err;
      }

      for (const e of events) {
        if (typeof e.EventID !== 'number') continue;
        if (e.EventID <= this.lastEventId) continue;
        this.lastEventId = e.EventID;
        this.handleEvent(e);
      }

      this.schedule(this.opts.inGamePollMs);
    } catch (err) {
      console.error(`[lol] poll error: ${(err as Error).message}`);
      this.schedule(this.opts.outOfGamePollMs);
    }
  }

  private handleEvent(e: LoLEvent): void {
    const type = toHighlightType(e.EventName);
    if (e.EventName === 'GameStart' && !this.seenGameStart) {
      this.seenGameStart = true;
      this.emit('game-start', { gameTime: e.EventTime });
    }
    if (e.EventName === 'GameEnd') {
      this.emit('game-end', { gameTime: e.EventTime });
    }
    if (type) {
      this.markerSeq += 1;
      const marker: Marker = {
        seq: this.markerSeq,
        gameTime: e.EventTime,
        wallTime: new Date().toISOString(),
        type,
        summary: summarizeEvent(e),
      };
      this.emit('marker', marker, e);
    }
  }
}
