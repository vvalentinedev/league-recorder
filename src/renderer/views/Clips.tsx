import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ClipDetail, ClipProgress, ClipSummary, RecorderApi } from '../../gui/protocol.js';
import type { ShortcutMap } from '../../shortcuts.js';
import { errorMessage, type BackendView } from '../backend';
import { EditableTitle } from '../components/EditableTitle';
import { MediaPlayer, type Theater } from '../components/MediaPlayer';
import { formatBytes, formatClock, formatDay, formatTime, plural } from '../format';
import { FilmIcon, FolderIcon, RefreshIcon, TrashIcon } from '../icons';

interface Props {
  api: RecorderApi;
  backend: BackendView;
  shortcuts: ShortcutMap;
  theater: Theater;
}

export function Clips({ api, backend, shortcuts, theater }: Props) {
  const [clips, setClips] = useState<ClipSummary[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const refresh = useCallback(() => setReloadTick((t) => t + 1), []);

  useEffect(() => {
    let alive = true;
    api
      .listClips()
      .then((list) => {
        if (!alive) return;
        setClips(list);
        setError(null);
      })
      .catch((err: unknown) => alive && setError(errorMessage(err)));
    return () => {
      alive = false;
    };
  }, [api, backend.clipsTick, reloadTick]);

  const selected = clips?.find((c) => c.id === selectedId) ?? clips?.[0] ?? null;
  const totalBytes = useMemo(() => (clips ?? []).reduce((sum, c) => sum + (c.videoBytes ?? 0), 0), [clips]);

  const replace = (next: ClipSummary) => setClips((prev) => prev?.map((c) => (c.id === next.id ? next : c)) ?? prev);

  const rename = async (c: ClipSummary, title: string) => {
    try {
      replace(await api.renameClip(c.id, title));
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
      throw err;
    }
  };

  return (
    <div className={theater.on && selected ? 'recordings theater' : 'recordings'}>
      <aside className="list-pane">
        <div className="list-head">
          <span className="muted">{clips ? plural(clips.length, 'clip') : ''}</span>
          <button className="icon-btn" title="Refresh" onClick={refresh}>
            <RefreshIcon />
          </button>
        </div>

        {error && <div className="inline-error">{error}</div>}

        <ul className="session-list">
          {clips === null && <li className="list-empty">Loading…</li>}
          {clips !== null && clips.length === 0 && (
            <li className="list-empty">No clips yet. Open a recording, press Clip, choose the part to keep and create the clip.</li>
          )}
          {clips?.map((c) => (
            <ClipRow
              key={c.id}
              clip={c}
              job={backend.clipJobs[c.id]}
              selected={selected?.id === c.id}
              onSelect={() => setSelectedId(c.id)}
              onRename={(title) => rename(c, title)}
            />
          ))}
        </ul>

        <div className="list-foot">
          <span title="Clips are never deleted automatically and don't count toward the recordings storage limit.">
            {formatBytes(totalBytes)} in clips
          </span>
          <button className="icon-btn" title="Open clips folder" onClick={() => void api.openClips()}>
            <FolderIcon />
          </button>
        </div>
      </aside>

      <section className="detail-pane">
        {selected ? (
          <ClipPlayer
            key={selected.id}
            api={api}
            summary={selected}
            job={backend.clipJobs[selected.id]}
            shortcuts={shortcuts}
            theater={theater}
            onChange={replace}
            onDeleted={() => {
              setSelectedId(null);
              refresh();
            }}
          />
        ) : (
          <div className="detail-empty">Select a clip to play it.</div>
        )}
      </section>
    </div>
  );
}

export function progressText(job: ClipProgress | undefined): string {
  if (!job) return 'Waiting…';
  const pct = job.fraction !== undefined ? ` ${Math.round(job.fraction * 100)}%` : '';
  switch (job.phase) {
    case 'queued':
      return 'Waiting for the clip before it…';
    case 'download':
      return `Downloading ffmpeg (first clip only)…${pct}`;
    case 'cutting':
      return `Cutting…${pct}`;
    case 'thumbnail':
      return 'Finishing…';
    default:
      return '';
  }
}

function ClipRow({
  clip: c,
  job,
  selected,
  onSelect,
  onRename,
}: {
  clip: ClipSummary;
  job: ClipProgress | undefined;
  selected: boolean;
  onSelect: () => void;
  onRename: (title: string) => Promise<void>;
}) {
  return (
    <li className={selected ? 'session-row clip-row-item selected' : 'session-row clip-row-item'} onClick={onSelect}>
      <div className="thumb">{c.thumbUrl ? <img src={c.thumbUrl} alt="" draggable={false} /> : <FilmIcon />}</div>
      <div className="row-main">
        <div className="row-title">
          <EditableTitle value={c.title} placeholder="Clip" onRename={onRename}>
            <span className="row-name">{c.title}</span>
          </EditableTitle>
        </div>
        <div className="row-meta">
          {c.status === 'processing' ? (
            <span className="row-progress">
              <span>{progressText(job)}</span>
              <span className="meter">
                <span style={{ width: `${Math.round((job?.fraction ?? 0) * 100)}%` }} />
              </span>
            </span>
          ) : c.status === 'failed' ? (
            <span className="tag warn">Failed</span>
          ) : (
            <>
              <span>{formatClock(c.durationSec)}</span>
              <span>{formatDay(c.createdAt)}</span>
            </>
          )}
        </div>
      </div>
    </li>
  );
}

function ClipPlayer({
  api,
  summary,
  job,
  shortcuts,
  theater,
  onChange,
  onDeleted,
}: {
  api: RecorderApi;
  summary: ClipSummary;
  job: ClipProgress | undefined;
  shortcuts: ShortcutMap;
  theater: Theater;
  onChange: (c: ClipSummary) => void;
  onDeleted: () => void;
}) {
  const [detail, setDetail] = useState<ClipDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** The video starts on a keyframe up to a few seconds before the chosen start: markers move by that much. */
  const [leadIn, setLeadIn] = useState(0);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    let alive = true;
    api
      .getClip(summary.id)
      .then((d) => alive && setDetail(d))
      .catch((err: unknown) => alive && setError(errorMessage(err)));
    return () => {
      alive = false;
    };
  }, [api, summary.id, summary.status]);

  const markers = useMemo(
    () => (detail?.markers ?? []).map((m) => ({ ...m, videoTimeSec: m.videoTimeSec + leadIn })),
    [detail, leadIn],
  );
  const mediaUrl = detail?.mediaUrl ?? null;

  const rename = async (title: string) => {
    try {
      onChange(await api.renameClip(summary.id, title));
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
      if (await api.deleteClip(summary.id)) {
        onDeleted();
        return;
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
    if (v && mediaUrl) {
      v.src = mediaUrl;
      v.currentTime = resumeAt;
    }
  };

  const src = summary.source;
  const from = src.title ?? `${formatDay(src.startedAt)} ${formatTime(src.startedAt)}`;
  const processing = summary.status === 'processing';

  return (
    <div className="player">
      <div className="player-head">
        <div>
          <h2>
            <EditableTitle value={summary.title} placeholder="Clip" onRename={rename}>
              {summary.title}
            </EditableTitle>
          </h2>
          <div className="player-meta">
            <span>
              From {from}, {formatClock(summary.startSec)}–{formatClock(summary.endSec)}
            </span>
            <span>{formatClock(summary.durationSec)}</span>
            {summary.videoBytes !== null && <span>{formatBytes(summary.videoBytes)}</span>}
            <span>
              Made {formatDay(summary.createdAt)} {formatTime(summary.createdAt)}
            </span>
          </div>
        </div>
        <div className="actions">
          <button className="btn ghost" disabled={busy || processing} onClick={() => void api.revealClip(summary.id).catch((e: unknown) => setError(errorMessage(e)))}>
            <FolderIcon />
            Show in folder
          </button>
          <button className="btn ghost danger" disabled={busy} onClick={() => void remove()}>
            <TrashIcon />
            {processing ? 'Cancel' : 'Delete'}
          </button>
        </div>
      </div>

      {error && <div className="inline-error">{error}</div>}
      {summary.status === 'failed' && <div className="inline-error">This clip could not be made: {summary.error ?? 'unknown error'}</div>}

      {processing ? (
        <div className="video-wrap">
          <div className="video-placeholder clip-progress">
            <span>{progressText(job)}</span>
            <div className="meter">
              <div style={{ width: `${Math.round((job?.fraction ?? 0) * 100)}%` }} />
            </div>
          </div>
        </div>
      ) : (
        <MediaPlayer
          videoRef={videoRef}
          mediaUrl={mediaUrl}
          durationHint={summary.durationSec}
          markers={markers}
          shortcuts={shortcuts}
          placeholder={detail && summary.status === 'failed' ? 'No video.' : ''}
          theater={theater}
          onDuration={(d) => setLeadIn(Math.max(0, d - summary.durationSec))}
        />
      )}
    </div>
  );
}
