// Runs match enrichment (src/core/media/match-enrich.ts) one pass at a time:
// at startup, whenever a game starts or ends (the League client is surely
// running then), and a few times after a game, since the client's match
// history takes a while to list a game that just ended.
import { enrichSessions, type EnrichDeps } from '../core/media/match-enrich.js';
import type { LibraryOptions } from '../core/media/library.js';

const AFTER_GAME_RETRIES_MS = [30_000, 120_000, 360_000];

export class MatchUpdater {
  private chain: Promise<void> = Promise.resolve();
  private timers = new Set<NodeJS.Timeout>();

  constructor(
    private options: () => LibraryOptions,
    private deps: EnrichDeps,
    private onChanged: (ids: string[]) => void,
  ) {}

  /** Completes the given sessions, or every session; queued behind a pass already running. */
  run(ids?: string[]): Promise<void> {
    this.chain = this.chain
      .then(() => enrichSessions(this.options(), this.deps, ids))
      .then((changed) => {
        if (changed.length) this.onChanged(changed);
      })
      .catch((err: Error) => console.log(`[match] update failed: ${err.message}`));
    return this.chain;
  }

  /** A recording was just saved: complete it now and again as match history catches up. */
  afterGame(id: string): void {
    void this.run([id]);
    for (const ms of AFTER_GAME_RETRIES_MS) {
      const t = setTimeout(() => {
        this.timers.delete(t);
        void this.run([id]);
      }, ms);
      t.unref?.();
      this.timers.add(t);
    }
  }

  stop(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }
}
