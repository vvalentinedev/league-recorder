import { EventEmitter } from 'node:events';
import { LoLCertificateError, LoLClient, LoLEventsNotReadyError, LoLNotInGameError } from './client.js';
import { summarizeEvent, toHighlightType, type GameInfo, type LoLEvent, type Marker } from './types.js';

/** Events still not ready this long into a game means they are being lost: say so. */
const NOT_READY_WARN_MS = 120_000;

export interface PollerOptions {
  inGamePollMs: number;
  outOfGamePollMs: number;
}

export interface PollerEvents {
  'game-start': (info: { gameTime: number }) => void;
  'game-end': (info: { gameTime: number }) => void;
  marker: (marker: Marker, raw: LoLEvent) => void;
  /** Every Live Client event, highlight or not, once each. */
  event: (raw: LoLEvent) => void;
  /** The game's mode and map, then again once the active player is known. */
  'game-info': (info: GameInfo) => void;
  'phase': (inGame: boolean) => void;
}

export class LoLPoller extends EventEmitter {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private inGame = false;
  // The game's first event (GameStart) has EventID 0, so nothing is seen yet at -1.
  private lastEventId = -1;
  private gameInfo: GameInfo | null = null;
  private notReadySince: number | null = null;
  private notReadyWarned = false;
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
          this.lastEventId = -1;
          this.gameInfo = null;
          this.notReadySince = null;
          this.notReadyWarned = false;
        }
      }

      if (!nowInGame || !stats) {
        this.schedule(this.opts.outOfGamePollMs);
        return;
      }

      await this.updateGameInfo(stats);

      let events: LoLEvent[] = [];
      try {
        events = await this.lol.getEvents();
        if (this.notReadySince !== null) {
          console.log(`[lol] events available after ${Math.round((Date.now() - this.notReadySince) / 1000)}s`);
          this.notReadySince = null;
        }
      } catch (err) {
        if (err instanceof LoLNotInGameError) {
          this.schedule(this.opts.outOfGamePollMs);
          return;
        }
        if (err instanceof LoLEventsNotReadyError) {
          this.noteNotReady(err);
          this.schedule(this.opts.inGamePollMs);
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

  /** Emits the game's mode and map once per game, and again when the active player (and their champion) is known. */
  private async updateGameInfo(stats: { gameMode: string; mapName?: string }): Promise<void> {
    if (this.gameInfo?.champion) return;
    const activePlayer = this.gameInfo?.activePlayer ?? (await this.lol.getActivePlayerName().catch(() => null)) ?? undefined;
    const champion = activePlayer ? ((await this.lol.getChampionOf(activePlayer).catch(() => null)) ?? undefined) : undefined;
    if (this.gameInfo && activePlayer === this.gameInfo.activePlayer && !champion) return;
    this.gameInfo = {
      gameMode: stats.gameMode,
      ...(stats.mapName ? { mapName: stats.mapName } : {}),
      ...(activePlayer ? { activePlayer } : {}),
      ...(champion ? { champion } : {}),
    };
    console.log(
      `[lol] game: mode=${stats.gameMode} map=${stats.mapName ?? '?'} player=${activePlayer ?? '(not yet known)'} champion=${champion?.key ?? '(not yet known)'}`,
    );
    this.emit('game-info', { ...this.gameInfo });
  }

  private noteNotReady(err: LoLEventsNotReadyError): void {
    if (this.notReadySince === null) {
      this.notReadySince = Date.now();
      console.log(`[lol] ${err.message} (normal during the loading screen)`);
    } else if (!this.notReadyWarned && Date.now() - this.notReadySince > NOT_READY_WARN_MS) {
      this.notReadyWarned = true;
      console.warn(`[lol] events still not ready after ${NOT_READY_WARN_MS / 1000}s: key moments are being lost. ${err.message}`);
    }
  }

  private handleEvent(e: LoLEvent): void {
    this.emit('event', e);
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
