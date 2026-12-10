import { useEffect, useRef, useState } from 'react';
import type { LibrarySession, RecorderApi, SessionDetail, SessionMarker } from '../../gui/protocol.js';
import { errorMessage } from '../backend';
import { currentMarkerIndex, expiryLabel, formatBytes, formatClock, formatDay, formatTime, markerInfo, plural } from '../format';
import { BookmarkIcon, FolderIcon, TrashIcon } from '../icons';

/** Seconds of lead-in when jumping to a marker, so you see what led up to it. */
const LEAD_IN_SEC = 3;

interface Props {
  api: RecorderApi;
  summary: LibrarySession;
  markerTick: number;
  onKeptChange: (s: LibrarySession) => void;
  onDeleted: () => void;
}

export function Player({ api, summary, markerTick, onKeptChange, onDeleted }: Props) {
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [videoError, setVideoError] = useState(false);
  const [time, setTime] = useState(0);
  const [videoDuration, setVideoDuration] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);

  // Refetch when the session changes underneath us (finalized, kept) and, while it
  // records, on every live marker.
  const liveTick = summary.status === 'recording' ? markerTick : 0;
  useEffect(() => {
    let alive = true;
    api
      .getSession(summary.id)
      .then((d) => alive && setDetail(d))
      .catch((err: unknown) => alive && setError(errorMessage(err)));
    return () => {
      alive = false;
    };
  }, [api, summary.id, summary.status, summary.endedAt, liveTick]);

  // The video src is managed by hand so it can be released before deletion
  // (Windows will not delete a file that is still open).
  const mediaUrl = detail?.mediaUrl ?? null;
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !mediaUrl) return;
    v.src = mediaUrl;
    return () => {
      v.removeAttribute('src');
      v.load();
    };
  }, [mediaUrl]);

  const duration = videoDuration ?? summary.durationSec ?? 0;
  const markers = detail?.markers ?? [];
  const activeIdx = currentMarkerIndex(markers, time);

  const seek = (t: number, play = true) => {
    const v = videoRef.current;
    if (!v || !mediaUrl) return;
    v.currentTime = Math.max(0, Math.min(t, duration || t));
    if (play) void v.play().catch(() => undefined);
  };

  const toggleKept = async () => {
    setBusy(true);
    try {
      onKeptChange(await api.setKept(summary.id, !summary.kept));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    const v = videoRef.current;
    const resumeAt = v?.currentTime ?? 0;
    if (v) {
      v.pause();
      v.removeAttribute('src');
      v.load();
    }
    setBusy(true);
    try {
      if (await api.deleteSession(summary.id)) {
        onDeleted();
        return;
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
    // Cancelled or failed: put the video back where it was.
    if (v && mediaUrl) {
      v.src = mediaUrl;
      v.currentTime = resumeAt;
    }
  };

  const expiry = summary.expiresAt ? expiryLabel(summary.expiresAt) : null;

  return (
    <div className="player">
      <div className="player-head">
        <div>
          <h2>
            {formatDay(summary.startedAt)} <span className="muted">{formatTime(summary.startedAt)}</span>
          </h2>
          <div className="player-meta">
            {summary.status === 'recording' && <span>Recording…</span>}
            {summary.status === 'partial' && <span className="tone-warn">Incomplete: the app stopped before the match ended</span>}
            {summary.durationSec !== null && <span>{formatClock(summary.durationSec)}</span>}
            {summary.videoBytes !== null && <span>{formatBytes(summary.videoBytes)}</span>}
            <span>{plural(markers.length, 'marker')}</span>
          </div>
        </div>
        <div className="actions">
          <button
            className={summary.kept ? 'btn keep on' : 'btn keep'}
            disabled={busy}
            aria-pressed={summary.kept}
            onClick={() => void toggleKept()}
          >
            <BookmarkIcon filled={summary.kept} />
            {summary.kept ? 'Kept' : 'Keep'}
          </button>
          <button className="btn ghost" disabled={busy} onClick={() => void api.revealSession(summary.id).catch((e: unknown) => setError(errorMessage(e)))}>
            <FolderIcon />
            Show in folder
          </button>
          <button className="btn ghost danger" disabled={busy || summary.status === 'recording'} onClick={() => void remove()}>
            <TrashIcon />
            Delete
          </button>
        </div>
      </div>

      <div className={`retention ${summary.kept ? 'kept' : expiry ? `tone-${expiry.tone}` : ''}`}>
        {summary.kept
          ? 'Kept: this recording will not expire.'
          : summary.status === 'recording'
            ? 'Still recording.'
            : expiry
              ? `${expiry.text} (${formatDay(summary.expiresAt!)} ${formatTime(summary.expiresAt!)}). Keep it to save it permanently.`
              : ''}
      </div>

      {error && <div className="inline-error">{error}</div>}

      <div className="video-wrap">
        {mediaUrl && !videoError ? (
          <video
            ref={videoRef}
            controls
            preload="metadata"
            onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
            onSeeked={(e) => setTime(e.currentTarget.currentTime)}
            onLoadedMetadata={(e) => Number.isFinite(e.currentTarget.duration) && setVideoDuration(e.currentTarget.duration)}
            onError={() => setVideoError(true)}
          />
        ) : (
          <div className="video-placeholder">
            {videoError
              ? 'This video could not be played here. Use “Show in folder” to open it in another player.'
              : summary.status === 'recording'
                ? 'The video will be available when the match ends.'
                : detail
                  ? 'No video was saved for this session.'
                  : ''}
          </div>
        )}
      </div>

      <Timeline markers={markers} duration={duration} time={time} activeIdx={activeIdx} onSeek={seek} />

      <MarkerList markers={markers} activeIdx={activeIdx} onSeek={(m) => seek(m.videoTimeSec - LEAD_IN_SEC)} canSeek={!!mediaUrl} />
    </div>
  );
}

function Timeline({
  markers,
  duration,
  time,
  activeIdx,
  onSeek,
}: {
  markers: SessionMarker[];
  duration: number;
  time: number;
  activeIdx: number;
  onSeek: (t: number) => void;
}) {
  if (duration <= 0) return <div className="timeline empty" />;
  const pct = (t: number) => `${Math.min(100, Math.max(0, (t / duration) * 100))}%`;
  return (
    <div
      className="timeline"
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        onSeek(((e.clientX - r.left) / r.width) * duration);
      }}
    >
      <div className="timeline-progress" style={{ width: pct(time) }} />
      {markers.map((m, i) => {
        const info = markerInfo(m.type);
        return (
          <button
            key={`${m.seq}-${i}`}
            className={`tick cat-${info.category}${i === activeIdx ? ' active' : ''}`}
            style={{ left: pct(m.videoTimeSec) }}
            title={`${formatClock(m.videoTimeSec)} · ${info.label}: ${m.summary}`}
            onClick={(e) => {
              e.stopPropagation();
              onSeek(m.videoTimeSec - LEAD_IN_SEC);
            }}
          />
        );
      })}
      <div className="playhead" style={{ left: pct(time) }} />
    </div>
  );
}

function MarkerList({
  markers,
  activeIdx,
  onSeek,
  canSeek,
}: {
  markers: SessionMarker[];
  activeIdx: number;
  onSeek: (m: SessionMarker) => void;
  canSeek: boolean;
}) {
  if (markers.length === 0) return <div className="markers-empty">No markers in this recording.</div>;
  return (
    <div className="markers">
      <table>
        <thead>
          <tr>
            <th className="col-time">Time</th>
            <th className="col-type">Event</th>
            <th>Details</th>
          </tr>
        </thead>
        <tbody>
          {markers.map((m, i) => {
            const info = markerInfo(m.type);
            return (
              <tr
                key={`${m.seq}-${i}`}
                className={`${i === activeIdx ? 'active' : ''}${canSeek ? ' seekable' : ''}`}
                onClick={() => canSeek && onSeek(m)}
              >
                <td className="col-time mono">{formatClock(m.videoTimeSec)}</td>
                <td className="col-type">
                  <span className={`swatch cat-${info.category}`} />
                  {info.label}
                </td>
                <td>{m.summary}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
