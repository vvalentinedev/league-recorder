// Runs storage housekeeping in the main process: deletes recordings past the
// age/size limits, watches free disk space, warns the user, and stops a
// recording before the disk fills. Electron-specific parts (notifications) are
// injected so this stays testable.
import type { LibraryOptions } from '../core/media/library.js';
import { readStorage, runCleanup, type DiskSpaceReader } from '../core/media/housekeeping.js';
import type { StoragePolicy } from '../core/media/storage.js';
import type { DiskLevel, LibraryChange, ServiceGuiEvent, StorageInfo } from './protocol.js';

export interface HousekeeperDeps {
  options(): LibraryOptions;
  policy(): StoragePolicy;
  /** A recording is being written right now. */
  isRecording(): boolean;
  stopRecording(reason: string): Promise<void>;
  emit(e: ServiceGuiEvent): void;
  notify(title: string, body: string): void;
  /** Tests (and LR_FAKE_FREE_GB) replace the real free-space reading. */
  diskSpace?: DiskSpaceReader;
}

const SWEEP_EVERY_MS = 60 * 60_000;
const CHECK_RECORDING_MS = 30_000;
const CHECK_IDLE_MS = 5 * 60_000;

export function gb(bytes: number): string {
  const v = bytes / 1024 ** 3;
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} GB`;
}

const now = () => new Date().toISOString();

export class Housekeeper {
  private queue: Promise<unknown> = Promise.resolve();
  private last: StorageInfo | null = null;
  private warnedLevel: DiskLevel = 'ok';
  private warnedLimit = false;
  private timers: NodeJS.Timeout[] = [];
  private lastSweep = 0;

  constructor(private deps: HousekeeperDeps) {}

  latest(): StorageInfo | null {
    return this.last;
  }

  /** All work runs one at a time so two sweeps never race over the same folder. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private log(message: string, kind: ServiceGuiEvent['kind'] = 'log'): void {
    this.deps.emit({ kind, message: `[storage] ${message}`, at: now() });
  }

  /** Delete what the limits say should go, then re-read storage. */
  sweep(why: string): Promise<StorageInfo> {
    return this.serial(async () => {
      this.lastSweep = Date.now();
      const { deleted, failed } = await runCleanup(this.deps.options(), this.deps.policy());
      if (deleted.length) {
        const freed = deleted.reduce((sum, d) => sum + d.bytes, 0);
        const byAge = deleted.filter((d) => d.reason === 'age').length;
        const bySize = deleted.length - byAge;
        const parts = [byAge && `${byAge} past the age limit`, bySize && `${bySize} over the size limit`].filter(Boolean);
        this.log(`deleted ${deleted.length} recording(s) (${parts.join(', ')}), freed ${gb(freed)} — ${why}`);
        const change: LibraryChange = { ids: deleted.map((d) => d.id), change: 'deleted' };
        this.deps.emit({ kind: 'library', message: `${deleted.length} session(s) deleted`, at: now(), data: change });
      }
      for (const f of failed) this.log(`could not delete ${f.id} yet (${f.error}); will retry`);
      return this.refresh();
    });
  }

  /** Re-read usage and free space without deleting anything. */
  check(): Promise<StorageInfo> {
    return this.serial(() => this.refresh());
  }

  /**
   * Recorder start guard: make room first, then refuse to record when the disk
   * is critically full (a recording would fail partway anyway).
   */
  async canStart(): Promise<boolean> {
    const info = await this.sweep('before recording');
    if (info.level !== 'critical') return true;
    this.log(`not recording this match: only ${gb(info.freeBytes ?? 0)} free on the recordings drive`, 'error');
    this.deps.notify('Not recording this match', `The recordings drive is almost full (${gb(info.freeBytes ?? 0)} free). Free up space or lower the storage limit.`);
    return false;
  }

  private async refresh(): Promise<StorageInfo> {
    const info = await readStorage(this.deps.options(), this.deps.policy(), this.deps.diskSpace);
    this.last = info;
    this.deps.emit({ kind: 'storage', message: 'storage', at: now(), data: info });
    await this.react(info);
    return info;
  }

  private async react(info: StorageInfo): Promise<void> {
    const free = gb(info.freeBytes ?? 0);
    if (info.level === 'critical' && this.deps.isRecording()) {
      this.log(`only ${free} free: stopping the recording before the disk fills`, 'error');
      this.deps.notify('Recording stopped', `The recordings drive is almost full (${free} free). The match so far was saved.`);
      this.warnedLevel = 'critical';
      await this.deps.stopRecording('disk almost full');
    } else if (info.level !== this.warnedLevel) {
      // Warn when things get worse, not on every check.
      if (info.level === 'critical') {
        this.log(`only ${free} free on the recordings drive; new matches won't be recorded`, 'error');
        this.deps.notify('Disk almost full', `Only ${free} free on the recordings drive. New matches won't be recorded until there's more space.`);
      } else if (info.level === 'low' && this.warnedLevel === 'ok') {
        this.log(`low disk space: ${free} free, a match takes about ${gb(info.matchBytes)}`);
        this.deps.notify('Low disk space', `${free} free on the recordings drive; a match takes about ${gb(info.matchBytes)}.`);
      }
      this.warnedLevel = info.level;
    }
    // When the disk is already critical that warning says nothing new.
    if (info.limitExceedsDisk && !this.warnedLimit && info.level !== 'critical') {
      this.log(`the ${gb(info.maxStorageBytes)} storage limit is more than the drive has free (${free})`);
    }
    this.warnedLimit = info.limitExceedsDisk;
  }

  start(): void {
    this.stop();
    void this.sweep('startup').catch((err: Error) => this.log(`sweep failed: ${err.message}`, 'error'));
    let lastCheck = Date.now();
    const tick = setInterval(() => {
      const t = Date.now();
      if (t - this.lastSweep >= SWEEP_EVERY_MS) {
        lastCheck = t;
        void this.sweep('hourly').catch((err: Error) => this.log(`sweep failed: ${err.message}`, 'error'));
      } else if (this.deps.isRecording() || t - lastCheck >= CHECK_IDLE_MS) {
        lastCheck = t;
        void this.check().catch(() => undefined);
      }
    }, CHECK_RECORDING_MS);
    tick.unref?.();
    this.timers.push(tick);
  }

  stop(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
  }
}
