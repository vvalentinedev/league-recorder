import { useEffect, useRef, useState } from 'react';
import type { LibrarySession, RecorderApi, SessionDetail } from '../../gui/protocol.js';
import type { ShortcutMap } from '../../shortcuts.js';
import { errorMessage } from '../backend';
import { EditableTitle } from '../components/EditableTitle';
import { MediaPlayer, type ClipFeature, type Theater } from '../components/MediaPlayer';
import { markersIn } from '../timeline';
import { expiryLabel, formatBytes, formatClock, formatDay, formatTime, plural, suggestClipTitle } from '../format';
import { BookmarkIcon, FolderIcon, TrashIcon } from '../icons';

interface Props {
  api: RecorderApi;
  summary: LibrarySession;
  markerTick: number;
  shortcuts: ShortcutMap;
  theater: Theater;
  onChange: (s: LibrarySession) => void;
  onDeleted: () => void;
  onOpenClips: () => void;
}

/** A recording: plays it, and cuts clips out of it. */
export function Player({ api, summary, markerTick, shortcuts, theater, onChange, onDeleted, onOpenClips }: Props) {
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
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

  const mediaUrl = detail?.mediaUrl ?? null;
  const markers = detail?.markers ?? [];

  const toggleKept = async () => {
    setBusy(true);
    try {
      onChange(await api.setKept(summary.id, !summary.kept));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const rename = async (title: string) => {
    try {
      onChange(await api.renameSession(summary.id, title));
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
      throw err;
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

  const clip: ClipFeature = {
    unavailable: summary.status === 'recording' ? 'This match is still being recorded: clip it once it ends.' : null,
    suggestTitle: (r) => suggestClipTitle(markersIn(markers, r), r.start),
    create: async (r, title) => {
      await api.createClip({ sessionId: summary.id, startSec: r.start, endSec: r.end, title });
    },
  };

  const expiry = summary.expiresAt ? expiryLabel(summary.expiresAt) : null;
  const when = `${formatDay(summary.startedAt)} ${formatTime(summary.startedAt)}`;

  return (
    <div className="player">
      <div className="player-head">
        <div>
          <h2>
            <EditableTitle value={summary.title ?? ''} placeholder={when} onRename={rename}>
              {summary.title ?? (
                <>
                  {formatDay(summary.startedAt)} <span className="muted">{formatTime(summary.startedAt)}</span>
                </>
              )}
            </EditableTitle>
          </h2>
          <div className="player-meta">
            {summary.title && <span>{when}</span>}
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
              ? `${expiry.text} (${formatDay(summary.expiresAt!)} ${formatTime(summary.expiresAt!)}). Keep it, or clip the best parts, to save them.`
              : ''}
      </div>

      {error && <div className="inline-error">{error}</div>}

      <MediaPlayer
        videoRef={videoRef}
        mediaUrl={mediaUrl}
        durationHint={summary.durationSec ?? 0}
        markers={markers}
        shortcuts={shortcuts}
        placeholder={
          summary.status === 'recording'
            ? 'The video will be available when the match ends.'
            : detail
              ? 'No video was saved for this session.'
              : ''
        }
        clip={clip}
        theater={theater}
        clipQueuedNote={
          <button className="link" onClick={onOpenClips}>
            Open Clips
          </button>
        }
      />
    </div>
  );
}
