// The video, its zoomable timeline, the marker list and the keyboard
// shortcuts: everything recordings and clips play the same way. Recordings
// also pass `clip`, which adds choosing a part to cut into a clip.
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { SessionMarker } from '../../gui/protocol.js';
import { SEEK_STEP_SEC, comboFromEvent, comboLabel, isAppAction, type PlayerAction, type ShortcutAction, type ShortcutMap } from '../../shortcuts.js';
import { errorMessage } from '../backend';
import { currentMarkerIndex, formatClock, formatClockPrecise } from '../format';
import { PlayIcon, ScissorsIcon, TheaterIcon, ZoomInIcon, ZoomOutIcon } from '../icons';
import {
  MIN_VIEW_SEC,
  ZOOM_STEP,
  clampView,
  defaultClipRange,
  followView,
  fullView,
  isZoomed,
  nextMarkerTime,
  prevMarkerTime,
  setRangeEnd,
  setRangeStart,
  zoomView,
  type RangeDrag,
  type Span,
} from '../timeline';
import { Kbd } from './Kbd';
import { MarkerList } from './MarkerList';
import { Timeline } from './Timeline';

/** Seconds of lead-in when jumping to a marker, so you see what led up to it. */
export const LEAD_IN_SEC = 3;

export interface ClipFeature {
  /** Why a clip can't be made right now (e.g. still recording), or null. */
  unavailable: string | null;
  suggestTitle: (range: Span) => string;
  /** Queues the clip; rejects with a message to show. */
  create: (range: Span, title: string) => Promise<void>;
}

interface Props {
  /** The parent can release the video before deleting its file (Windows won't delete an open file). */
  videoRef: RefObject<HTMLVideoElement | null>;
  mediaUrl: string | null;
  /** Used until the video reports its own length. */
  durationHint: number;
  markers: SessionMarker[];
  shortcuts: ShortcutMap;
  /** Shown instead of the video when there's none. */
  placeholder: string;
  clip?: ClipFeature;
  onDuration?: (d: number) => void;
  /** Shown under the clip controls after a clip is queued. */
  clipQueuedNote?: ReactNode;
  /** Theater mode: the list beside the player is hidden and the video gets its space. */
  theater?: Theater;
}

export interface Theater {
  on: boolean;
  toggle: () => void;
}

export function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
}

export function MediaPlayer({ videoRef, mediaUrl, durationHint, markers, shortcuts, placeholder, clip, onDuration, clipQueuedNote, theater }: Props) {
  const [time, setTime] = useState(0);
  const [videoDuration, setVideoDuration] = useState<number | null>(null);
  const [videoError, setVideoError] = useState(false);
  /** null: the whole video. */
  const [zoom, setZoom] = useState<Span | null>(null);
  const [range, setRange] = useState<Span | null>(null);
  /** null: use the suggested name. */
  const [clipTitle, setClipTitle] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [note, setNote] = useState<{ text: string; error: boolean; queued?: boolean } | null>(null);
  /** "Play clip" stops here. */
  const previewEnd = useRef<number | null>(null);

  // The video src is managed by hand so it can be released before deletion.
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !mediaUrl) return;
    v.src = mediaUrl;
    return () => {
      v.removeAttribute('src');
      v.load();
    };
  }, [mediaUrl, videoRef]);

  const duration = videoDuration ?? durationHint;
  const view = zoom ? clampView(zoom, duration) : fullView(duration);
  const zoomed = isZoomed(view, duration);
  const activeIdx = currentMarkerIndex(markers, time);
  const canPlay = !!mediaUrl && !videoError;

  const changeView = (v: Span) => setZoom(isZoomed(v, duration) ? v : null);

  const onTime = (t: number) => {
    setTime(t);
    setZoom((z) => (z ? followView(clampView(z, duration), duration, t) : z));
    const v = videoRef.current;
    if (previewEnd.current !== null && v && t >= previewEnd.current) {
      previewEnd.current = null;
      v.pause();
    }
  };

  const seek = (t: number, play?: boolean) => {
    const v = videoRef.current;
    if (!v || !canPlay) return;
    v.currentTime = Math.max(0, Math.min(t, duration || t));
    onTime(v.currentTime);
    if (play) void v.play().catch(() => undefined);
  };
  const seekBy = (dt: number) => seek((videoRef.current?.currentTime ?? time) + dt);

  const zoomBy = (factor: number) => duration > 0 && changeView(zoomView(view, duration, factor, time));

  const titleFor = (r: Span) => clipTitle ?? clip?.suggestTitle(r) ?? '';

  const startClip = () => {
    if (!clip || !canPlay || duration <= 0) return;
    if (clip.unavailable) {
      setNote({ text: clip.unavailable, error: true });
      return;
    }
    setRange(defaultClipRange(time, duration));
    setClipTitle(null);
    setNote(null);
  };

  const cancelClip = () => {
    setRange(null);
    previewEnd.current = null;
  };

  const createClip = async () => {
    if (!clip || !range || creating) return;
    setCreating(true);
    setNote(null);
    try {
      await clip.create(range, titleFor(range).trim());
      setRange(null);
      setNote({ text: 'Making the clip in the background.', error: false, queued: true });
    } catch (err) {
      setNote({ text: errorMessage(err), error: true });
    } finally {
      setCreating(false);
    }
  };

  const onRangeChange = (r: Span, kind: RangeDrag) => {
    setRange(r);
    previewEnd.current = null;
    videoRef.current?.pause();
    seek(kind === 'end' ? r.end : r.start);
  };

  const playClip = () => {
    if (!range) return;
    previewEnd.current = range.end;
    seek(range.start, true);
  };

  // Each shortcut returns whether it did something: unhandled keys keep their usual effect.
  const actions: Record<PlayerAction, () => boolean> = {
    playPause: () => {
      const v = videoRef.current;
      if (!v || !canPlay) return false;
      previewEnd.current = null;
      if (v.paused) void v.play().catch(() => undefined);
      else v.pause();
      return true;
    },
    seekBackFine: () => (seekBy(-SEEK_STEP_SEC.fine), canPlay),
    seekForwardFine: () => (seekBy(SEEK_STEP_SEC.fine), canPlay),
    seekBack: () => (seekBy(-SEEK_STEP_SEC.normal), canPlay),
    seekForward: () => (seekBy(SEEK_STEP_SEC.normal), canPlay),
    seekBackLarge: () => (seekBy(-SEEK_STEP_SEC.large), canPlay),
    seekForwardLarge: () => (seekBy(SEEK_STEP_SEC.large), canPlay),
    prevMarker: () => {
      const t = prevMarkerTime(markers, time, LEAD_IN_SEC);
      if (t !== null) seek(t);
      return canPlay;
    },
    nextMarker: () => {
      const t = nextMarkerTime(markers, time, LEAD_IN_SEC);
      if (t !== null) seek(t);
      return canPlay;
    },
    theaterMode: () => {
      if (!theater) return false;
      theater.toggle();
      return true;
    },
    fullscreen: () => {
      if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => undefined);
        return true;
      }
      const v = videoRef.current;
      if (!v || !canPlay) return false;
      void v.requestFullscreen().catch(() => undefined);
      return true;
    },
    zoomIn: () => (zoomBy(ZOOM_STEP), duration > 0),
    zoomOut: () => (zoomBy(1 / ZOOM_STEP), duration > 0),
    zoomFit: () => (setZoom(null), duration > 0),
    clipStart: () => {
      if (!clip || range) return false;
      startClip();
      return true;
    },
    clipSetStart: () => {
      if (!range) return false;
      setRange(setRangeStart(range, time, duration));
      return true;
    },
    clipSetEnd: () => {
      if (!range) return false;
      setRange(setRangeEnd(range, time, duration));
      return true;
    },
    clipCreate: () => {
      if (!range) return false;
      void createClip();
      return true;
    },
    clipCancel: () => {
      if (!range) return false;
      cancelClip();
      return true;
    },
  };

  // The window listener always calls this render's actions.
  const actionsRef = useRef(actions);
  useEffect(() => {
    actionsRef.current = actions;
  });

  useEffect(() => {
    // App-wide shortcuts (switching sections) are the shell's, not the player's.
    const byCombo = new Map<string, PlayerAction>();
    for (const [action, combo] of Object.entries(shortcuts) as [ShortcutAction, string][]) {
      if (combo && !isAppAction(action) && !byCombo.has(combo)) byCombo.set(combo, action);
    }
    // A key we handled must not also press the focused button (Space and Enter click on release).
    let handledCode: string | null = null;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isTyping(e.target)) return;
      const combo = comboFromEvent(e);
      const action = combo ? byCombo.get(combo) : undefined;
      if (!action) return;
      const once =
        action === 'clipStart' ||
        action === 'clipCreate' ||
        action === 'clipCancel' ||
        action === 'playPause' ||
        action === 'theaterMode' ||
        action === 'fullscreen';
      if (e.repeat && once) {
        e.preventDefault();
        return;
      }
      if (actionsRef.current[action]()) {
        e.preventDefault();
        e.stopPropagation();
        handledCode = e.code;
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (handledCode && e.code === handledCode) {
        e.preventDefault();
        handledCode = null;
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
    };
  }, [shortcuts]);

  const len = range ? range.end - range.start : 0;

  return (
    <>
      <div className="video-wrap">
        {mediaUrl && !videoError ? (
          <video
            ref={videoRef}
            controls
            preload="metadata"
            onTimeUpdate={(e) => onTime(e.currentTarget.currentTime)}
            onSeeked={(e) => onTime(e.currentTarget.currentTime)}
            onLoadedMetadata={(e) => {
              const d = e.currentTarget.duration;
              if (Number.isFinite(d)) {
                setVideoDuration(d);
                onDuration?.(d);
              }
            }}
            onError={() => setVideoError(true)}
          />
        ) : (
          <div className="video-placeholder">
            {videoError ? 'This video could not be played here. Use “Show in folder” to open it in another player.' : placeholder}
          </div>
        )}
      </div>

      <Timeline
        duration={duration}
        view={view}
        time={time}
        markers={markers}
        activeIdx={activeIdx}
        onSeek={(t) => seek(t, !range)}
        onSeekMarker={(m) => seek(m.videoTimeSec - LEAD_IN_SEC, !range)}
        onViewChange={changeView}
        range={range}
        onRangeChange={onRangeChange}
      />

      <div className="timeline-bar">
        <div className="zoom-controls">
          <button
            className="icon-btn"
            disabled={!zoomed}
            onClick={() => zoomBy(1 / ZOOM_STEP)}
            title={`Zoom out (${comboLabel(shortcuts.zoomOut)})`}
            aria-label="Zoom out"
          >
            <ZoomOutIcon />
          </button>
          <button
            className="icon-btn"
            disabled={duration <= 0 || view.end - view.start <= Math.min(MIN_VIEW_SEC, duration) + 1e-6}
            onClick={() => zoomBy(ZOOM_STEP)}
            title={`Zoom in (${comboLabel(shortcuts.zoomIn)})`}
            aria-label="Zoom in"
          >
            <ZoomInIcon />
          </button>
          <span className="muted mono">
            {zoomed ? `${formatClock(view.start)} – ${formatClock(view.end)}` : 'Whole video'}
          </span>
        </div>
        <span className="mono">
          {formatClock(time)} <span className="muted">/ {formatClock(duration)}</span>
        </span>
        {clip && !range && (
          <button className="btn" disabled={!canPlay || duration <= 0} onClick={startClip}>
            <ScissorsIcon />
            Clip
            <Kbd combo={shortcuts.clipStart} />
          </button>
        )}
        {theater && (
          <button
            className={theater.on ? 'icon-btn theater-toggle on' : 'icon-btn theater-toggle'}
            aria-pressed={theater.on}
            onClick={theater.toggle}
            title={`${theater.on ? 'Exit theater mode' : 'Theater mode'} (${comboLabel(shortcuts.theaterMode)})`}
            aria-label="Theater mode"
          >
            <TheaterIcon on={theater.on} />
          </button>
        )}
      </div>

      {range && (
        <div className="clip-editor">
          <div className="clip-row">
            <button className="btn ghost" onClick={() => setRange(setRangeStart(range, time, duration))} title="Set the start at the playhead">
              Start <span className="mono">{formatClockPrecise(range.start)}</span>
              <Kbd combo={shortcuts.clipSetStart} />
            </button>
            <button className="btn ghost" onClick={() => setRange(setRangeEnd(range, time, duration))} title="Set the end at the playhead">
              End <span className="mono">{formatClockPrecise(range.end)}</span>
              <Kbd combo={shortcuts.clipSetEnd} />
            </button>
            <span className="muted">
              Length <span className="mono">{formatClockPrecise(len)}</span>
            </span>
            <button className="btn ghost" onClick={playClip}>
              <PlayIcon />
              Play clip
            </button>
          </div>
          <div className="clip-row">
            <input
              className="clip-title"
              value={titleFor(range)}
              maxLength={100}
              placeholder="Clip name"
              aria-label="Clip name"
              onChange={(e) => setClipTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void createClip();
                else if (e.key === 'Escape') cancelClip();
              }}
            />
            <button className="btn primary" disabled={creating} onClick={() => void createClip()}>
              Create clip
              <Kbd combo={shortcuts.clipCreate} />
            </button>
            <button className="btn ghost" disabled={creating} onClick={cancelClip}>
              Cancel
              <Kbd combo={shortcuts.clipCancel} />
            </button>
          </div>
          <small>
            Drag the edges on the timeline, or move the playhead and set them. Clips are cut without re-encoding, so a
            clip may start a few seconds before the chosen start (on the nearest keyframe), never after it.
          </small>
        </div>
      )}

      {note && (
        <div className={note.error ? 'inline-note tone-danger' : 'inline-note muted'}>
          {note.text} {note.queued && clipQueuedNote}
        </div>
      )}

      <MarkerList markers={markers} activeIdx={activeIdx} onSeek={(m) => seek(m.videoTimeSec - LEAD_IN_SEC, !range)} canSeek={canPlay} />
    </>
  );
}
