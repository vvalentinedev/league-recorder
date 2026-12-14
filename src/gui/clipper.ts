// Makes clips in the background, one at a time: downloads ffmpeg the first
// time, cuts the part of the recording into the clip's folder, grabs a
// thumbnail, and reports progress. While a clip is queued or being cut, its
// recording counts as busy so nothing deletes it from under ffmpeg.
// Electron-free (the window and log are injected) so this stays testable.
import { rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  CLIP_THUMB,
  CLIP_VIDEO,
  ClipError,
  clipMarkers,
  createClipFolder,
  getClip,
  removeClipFolder,
  updateClip,
  type ClipsOptions,
} from '../core/media/clips.js';
import { clipArgs, runFfmpeg, thumbnailArgs, type FfmpegRun, type FfmpegRunner } from '../core/media/ffmpeg.js';
import { findSessionVideo, getSession, sessionDir, type LibraryOptions } from '../core/media/library.js';
import type { DownloadProgress } from '../download.js';
import type { ClipProgress, ClipSummary, CreateClipRequest, ServiceGuiEvent } from './protocol.js';

export interface ClipperDeps {
  /** Where clips go (activeIds is filled in here). */
  clipsOptions(): Omit<ClipsOptions, 'activeIds'>;
  libraryOptions(): LibraryOptions;
  /** ffmpeg's path, downloading it first if needed. */
  ensureFfmpeg(onProgress: (p: DownloadProgress) => void): Promise<string>;
  /** Log lines. */
  emit(e: ServiceGuiEvent): void;
  /** Progress, for the window only (ticks would flood the log). */
  progress(p: ClipProgress): void;
  /** Tests replace ffmpeg. */
  run?: FfmpegRunner;
}

interface Job {
  id: string;
  dir: string;
  sessionId: string;
  input: string;
  startSec: number;
  endSec: number;
  title: string;
  cancelled: boolean;
  run: FfmpegRun | null;
  last: ClipProgress;
}

const now = () => new Date().toISOString();

/** Clips are cut by the second; a little past the recording's end is fine (ffmpeg stops at the end of the file). */
const END_SLACK_SEC = 5;

export class Clipper {
  private jobs = new Map<string, Job>();
  private queue: Promise<void> = Promise.resolve();

  constructor(private deps: ClipperDeps) {}

  private get run(): FfmpegRunner {
    return this.deps.run ?? runFfmpeg;
  }

  /** Clips queued or being made. */
  activeIds(): ReadonlySet<string> {
    return new Set(this.jobs.keys());
  }

  /** Recordings a queued or running clip reads from. */
  busySessions(): ReadonlySet<string> {
    return new Set([...this.jobs.values()].map((j) => j.sessionId));
  }

  /** The latest progress of every clip queued or being made. */
  progress(): ClipProgress[] {
    return [...this.jobs.values()].map((j) => j.last);
  }

  options(): ClipsOptions {
    return { ...this.deps.clipsOptions(), activeIds: this.activeIds() };
  }

  private log(message: string, kind: ServiceGuiEvent['kind'] = 'log'): void {
    this.deps.emit({ kind, message: `[clips] ${message}`, at: now() });
  }

  private report(job: Job, p: Omit<ClipProgress, 'id'>): void {
    job.last = { id: job.id, ...p };
    this.deps.progress(job.last);
  }

  /** Checks the request, makes the clip's folder and queues the work. Resolves once queued. */
  async create(req: CreateClipRequest): Promise<ClipSummary> {
    const lib = this.deps.libraryOptions();
    const session = await getSession(lib, req.sessionId);
    if (session.status === 'recording') throw new ClipError('This match is still being recorded: clip it once it ends.');
    const input = await findSessionVideo(sessionDir(lib.recordingsDir, req.sessionId));
    if (!input) throw new ClipError('This recording has no video to clip.');
    if (!(req.endSec - req.startSec >= 1)) throw new ClipError('A clip must be at least 1 second long.');
    if (session.durationSec !== null && req.startSec >= session.durationSec + END_SLACK_SEC) {
      throw new ClipError('The clip starts after the end of the recording.');
    }

    const { id, dir } = await createClipFolder(this.options(), {
      title: req.title,
      startSec: req.startSec,
      endSec: req.endSec,
      source: { sessionId: session.id, startedAt: session.startedAt, title: session.title },
      markers: clipMarkers(session.markers, req.startSec, req.endSec),
    });
    const job: Job = {
      id,
      dir,
      sessionId: session.id,
      input,
      startSec: req.startSec,
      endSec: req.endSec,
      title: req.title,
      cancelled: false,
      run: null,
      last: { id, phase: 'queued' },
    };
    this.jobs.set(id, job);
    this.report(job, { phase: 'queued' });
    this.queue = this.queue.then(() => this.process(job));
    const { markers: _m, mediaUrl: _u, ...summary } = await getClip(this.options(), id);
    return summary;
  }

  /** Stop a clip that is queued or being made; its folder is removed. False if there's no such job. */
  cancel(id: string): boolean {
    const job = this.jobs.get(id);
    if (!job) return false;
    job.cancelled = true;
    job.run?.kill();
    return true;
  }

  /** Lets the queue finish (tests). */
  idle(): Promise<void> {
    return this.queue;
  }

  /** Quitting: stop every clip (an ffmpeg left behind would keep running), waiting at most `ms`. */
  async cancelAll(ms = 3000): Promise<void> {
    for (const id of this.jobs.keys()) this.cancel(id);
    await Promise.race([this.queue, new Promise((r) => setTimeout(r, ms).unref?.())]);
  }

  private async process(job: Job): Promise<void> {
    const video = join(job.dir, CLIP_VIDEO);
    const partial = `${video}.partial`;
    const duration = job.endSec - job.startSec;
    try {
      if (job.cancelled) throw new ClipError('cancelled');
      const exe = await this.deps.ensureFfmpeg((p) =>
        this.report(job, { phase: 'download', fraction: p.totalBytes ? p.receivedBytes / p.totalBytes : undefined, ...p }),
      );
      if (job.cancelled) throw new ClipError('cancelled');

      this.report(job, { phase: 'cutting', fraction: 0 });
      let lastReport = 0;
      job.run = this.run(exe, clipArgs({ input: job.input, output: partial, startSec: job.startSec, endSec: job.endSec }), (t) => {
        const at = Date.now();
        if (at - lastReport < 200) return;
        lastReport = at;
        this.report(job, { phase: 'cutting', fraction: Math.min(1, Math.max(0, t / duration)) });
      });
      await job.run.done;
      await rename(partial, video);

      this.report(job, { phase: 'thumbnail' });
      job.run = this.run(exe, thumbnailArgs({ input: video, output: join(job.dir, CLIP_THUMB), atSec: duration / 2 }));
      // A clip without a thumbnail is still a clip.
      await job.run.done.catch((err: Error) => this.log(`no thumbnail for "${job.title}": ${err.message}`));
      job.run = null;
      if (job.cancelled) throw new ClipError('cancelled');

      await updateClip(this.deps.clipsOptions(), job.id, { status: 'ready' });
      this.jobs.delete(job.id);
      this.report(job, { phase: 'done', fraction: 1 });
      this.log(`saved "${job.title}" (${Math.round(duration)} s)`);
    } catch (err) {
      // Settle the folder before the job goes, or a list read in between would call it interrupted.
      await rm(partial, { force: true }).catch(() => undefined);
      if (job.cancelled) {
        await removeClipFolder(this.deps.clipsOptions(), job.id).catch(() => undefined);
        this.jobs.delete(job.id);
        this.report(job, { phase: 'cancelled' });
        this.log(`cancelled "${job.title}"`);
        return;
      }
      const message = (err as Error).message;
      await updateClip(this.deps.clipsOptions(), job.id, { status: 'failed', error: message }).catch(() => undefined);
      this.jobs.delete(job.id);
      this.report(job, { phase: 'failed', error: message });
      this.log(`could not make "${job.title}": ${message}`, 'error');
    }
  }
}
