import { useCallback, useEffect, useMemo, useState, type KeyboardEvent, type MouseEvent } from 'react';
import type { LibrarySession, MatchSummary, RecorderApi, StorageInfo } from '../../gui/protocol.js';
import type { ShortcutMap } from '../../shortcuts.js';
import { errorMessage, type BackendView } from '../backend';
import { EditableTitle } from '../components/EditableTitle';
import type { Theater } from '../components/MediaPlayer';
import { expiryLabel, formatBytes, formatClock, formatDay, formatTime, nextSelection, outcomeLabel, plural } from '../format';
import { BookmarkIcon, FolderIcon, RefreshIcon, TrashIcon } from '../icons';
import { Player } from './Player';

type Filter = 'all' | 'kept' | 'unkept';

const FILTERS: [Filter, string][] = [
  ['all', 'All'],
  ['kept', 'Kept'],
  ['unkept', 'Not kept'],
];

interface Props {
  api: RecorderApi;
  backend: BackendView;
  shortcuts: ShortcutMap;
  theater: Theater;
  onOpenClips: () => void;
}

export function Recordings({ api, backend, shortcuts, theater, onOpenClips }: Props) {
  const [sessions, setSessions] = useState<LibrarySession[] | null>(null);
  // ids: the rows selected (in click order); anchor: where a Shift+click range starts.
  const [selection, setSelection] = useState<{ ids: string[]; anchor: string | null }>({ ids: [], anchor: null });
  const [filter, setFilter] = useState<Filter>('all');
  const [error, setError] = useState<string | null>(null);

  // Bumped by the refresh button and after deletions; the backend bumps libraryTick.
  const [reloadTick, setReloadTick] = useState(0);
  const refresh = useCallback(() => setReloadTick((t) => t + 1), []);
  // While a match records, live markers change its marker count.
  const liveTick = sessions?.some((s) => s.status === 'recording') ? backend.markerTick : 0;

  useEffect(() => {
    let alive = true;
    api
      .listSessions()
      .then((list) => {
        if (!alive) return;
        setSessions(list);
        setError(null);
      })
      .catch((err: unknown) => alive && setError(errorMessage(err)));
    return () => {
      alive = false;
    };
  }, [api, backend.libraryTick, reloadTick, liveTick]);

  const visible = useMemo(
    () => (sessions ?? []).filter((s) => filter === 'all' || (filter === 'kept' ? s.kept : !s.kept)),
    [sessions, filter],
  );

  // Keep a valid selection: the chosen sessions that still exist, else the newest one.
  const chosen = useMemo(
    () => selection.ids.map((id) => sessions?.find((s) => s.id === id)).filter((s): s is LibrarySession => !!s),
    [selection.ids, sessions],
  );
  const effective = chosen.length ? chosen : visible[0] ? [visible[0]] : [];
  const selected = effective.length === 1 ? effective[0]! : null;
  const selectedIds = new Set(effective.map((s) => s.id));

  const select = (e: MouseEvent, id: string) => {
    const ctrl = e.ctrlKey || e.metaKey;
    setSelection(
      nextSelection(
        visible.map((s) => s.id),
        effective.map((s) => s.id),
        selection.anchor ?? effective[0]?.id ?? null,
        id,
        { ctrl, shift: e.shiftKey },
      ),
    );
  };
  const clearSelection = () => setSelection((sel) => ({ ids: sel.anchor ? [sel.anchor] : [], anchor: sel.anchor }));

  const removeMany = async (list: LibrarySession[]) => {
    try {
      const result = await api.deleteSessions(list.map((s) => s.id));
      if (!result) return;
      setSelection({ ids: [], anchor: null });
      setError(
        result.failed.length
          ? `${plural(result.failed.length, 'recording')} not deleted: ${[...new Set(result.failed.map((f) => f.error))].join(' ')}`
          : null,
      );
      refresh();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const setManyKept = async (list: LibrarySession[], kept: boolean) => {
    try {
      for (const s of list) if (s.kept !== kept) replace(await api.setKept(s.id, kept));
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const onListKey = (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      setSelection({ ids: visible.map((s) => s.id), anchor: visible[0]?.id ?? null });
    } else if (e.key === 'Escape' && effective.length > 1) {
      clearSelection();
    } else if (e.key === 'Delete' && effective.length > 1) {
      // One recording: the player has its video open; its own Delete button lets go of it first.
      e.preventDefault();
      void removeMany(effective.filter((s) => s.status !== 'recording'));
    }
  };

  const replace = (next: LibrarySession) => setSessions((prev) => prev?.map((s) => (s.id === next.id ? next : s)) ?? prev);

  const toggleKept = async (s: LibrarySession) => {
    try {
      replace(await api.setKept(s.id, !s.kept));
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const rename = async (s: LibrarySession, title: string) => {
    try {
      replace(await api.renameSession(s.id, title));
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
      throw err;
    }
  };

  // Only a playing recording goes full width: with nothing to play, the list is the way back.
  const theaterOn = theater.on && effective.length === 1 && !!selected;

  return (
    <div className={theaterOn ? 'recordings theater' : 'recordings'}>
      <aside className="list-pane">
        <div className="list-head">
          <div className="segmented">
            {FILTERS.map(([id, label]) => (
              <button key={id} className={filter === id ? 'active' : ''} onClick={() => setFilter(id)}>
                {label}
              </button>
            ))}
          </div>
          <button className="icon-btn" title="Refresh" onClick={refresh}>
            <RefreshIcon />
          </button>
        </div>

        {error && <div className="inline-error">{error}</div>}

        <ul className="session-list" tabIndex={-1} onKeyDown={onListKey}>
          {sessions === null && <li className="list-empty">Loading…</li>}
          {sessions !== null && visible.length === 0 && (
            <li className="list-empty">
              {sessions.length === 0 ? 'No recordings yet. Matches are recorded automatically while watching.' : 'Nothing here.'}
            </li>
          )}
          {visible.map((s) => (
            <SessionRow
              key={s.id}
              session={s}
              selected={selectedIds.has(s.id)}
              onSelect={(e) => select(e, s.id)}
              onToggleKept={() => void toggleKept(s)}
              onRename={(title) => rename(s, title)}
            />
          ))}
        </ul>

        <div className="list-foot">
          <StorageMeter storage={backend.storage} count={sessions?.length ?? 0} />
          <button className="icon-btn" title="Open recordings folder" onClick={() => void api.openRecordings()}>
            <FolderIcon />
          </button>
        </div>
      </aside>

      <section className="detail-pane">
        {effective.length > 1 ? (
          <SelectionPanel
            sessions={effective}
            onDelete={() => void removeMany(effective)}
            onKeep={(kept) => void setManyKept(effective, kept)}
            onClear={clearSelection}
          />
        ) : selected ? (
          <Player
            key={selected.id}
            api={api}
            summary={selected}
            markerTick={backend.markerTick}
            shortcuts={shortcuts}
            theater={theater}
            onChange={replace}
            onOpenClips={onOpenClips}
            onDeleted={() => {
              setSelection({ ids: [], anchor: null });
              refresh();
            }}
          />
        ) : (
          <div className="detail-empty">Select a recording to play it.</div>
        )}
      </section>
    </div>
  );
}

function StorageMeter({ storage, count }: { storage: StorageInfo | null; count: number }) {
  if (!storage) return <span>{plural(count, 'recording')}</span>;
  const { usedBytes, maxStorageBytes, keptBytes, freeBytes, maxAgeHours, level } = storage;
  const pct = Math.min(100, (usedBytes / maxStorageBytes) * 100);
  const tone = level !== 'ok' ? level : pct >= 90 ? 'full' : 'ok';
  const extra = [keptBytes > 0 && `${formatBytes(keptBytes)} kept`, freeBytes !== null && `${formatBytes(freeBytes)} free`].filter(Boolean);
  return (
    <div
      className="storage"
      title={`Recordings you haven't kept are deleted ${maxAgeHours} hours after the match, or sooner once they pass ${formatBytes(maxStorageBytes)} (oldest first).`}
    >
      <div className="storage-text">
        <span>
          {formatBytes(usedBytes)} of {formatBytes(maxStorageBytes)}
        </span>
        <span>{extra.join(' · ')}</span>
      </div>
      <div className={`meter ${tone}`}>
        <div style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function SelectionPanel({
  sessions,
  onDelete,
  onKeep,
  onClear,
}: {
  sessions: LibrarySession[];
  onDelete: () => void;
  onKeep: (kept: boolean) => void;
  onClear: () => void;
}) {
  const bytes = sessions.reduce((n, s) => n + (s.videoBytes ?? 0), 0);
  const seconds = sessions.reduce((n, s) => n + (s.durationSec ?? 0), 0);
  const kept = sessions.filter((s) => s.kept).length;
  const recording = sessions.some((s) => s.status === 'recording');
  const allKept = kept === sessions.length;
  return (
    <div className="selection-panel">
      <h2>{plural(sessions.length, 'recording')} selected</h2>
      <div className="muted">
        {[formatClock(seconds), bytes > 0 && formatBytes(bytes), kept > 0 && `${kept} kept`].filter(Boolean).join(' · ')}
      </div>
      <div className="actions">
        <button className={allKept ? 'btn keep on' : 'btn keep'} aria-pressed={allKept} onClick={() => onKeep(!allKept)}>
          <BookmarkIcon filled={allKept} />
          {allKept ? 'Let them expire' : 'Keep all'}
        </button>
        <button className="btn ghost danger" disabled={recording} onClick={onDelete}>
          <TrashIcon />
          Delete {plural(sessions.length, 'recording')}
        </button>
        <button className="btn ghost" onClick={onClear}>
          Clear selection
        </button>
      </div>
      {recording && <div className="muted">A match in the selection is still recording: delete it once it ends.</div>}
      <p className="muted hint">Ctrl+click adds or removes a recording, Shift+click selects a range, Ctrl+A selects all.</p>
    </div>
  );
}

function ChampionIcon({ champion }: { champion: MatchSummary['champion'] }) {
  const [failed, setFailed] = useState(false);
  if (champion?.iconUrl && !failed) {
    return <img className="champ-icon" src={champion.iconUrl} alt={champion.name} title={champion.name} onError={() => setFailed(true)} />;
  }
  return (
    <div className="champ-icon placeholder" title={champion?.name ?? 'Champion unknown'}>
      {champion ? champion.name.slice(0, 2) : '?'}
    </div>
  );
}

function SessionRow({
  session: s,
  selected,
  onSelect,
  onToggleKept,
  onRename,
}: {
  session: LibrarySession;
  selected: boolean;
  onSelect: (e: MouseEvent) => void;
  onToggleKept: () => void;
  onRename: (title: string) => Promise<void>;
}) {
  const expiry = s.expiresAt ? expiryLabel(s.expiresAt) : null;
  const when = `${formatDay(s.startedAt)} ${formatTime(s.startedAt)}`;
  const outcome = outcomeLabel(s.match);
  const about = [s.match.mode, s.match.champion?.name].filter(Boolean).join(' · ');
  return (
    <li
      className={selected ? 'session-row selected' : 'session-row'}
      aria-selected={selected}
      onClick={onSelect}
      // Shift+click selects a range: don't also select the text in between.
      onMouseDown={(e) => e.shiftKey && e.preventDefault()}
    >
      <ChampionIcon champion={s.match.champion} />
      <div className="row-main">
        <div className="row-title">
          <EditableTitle value={s.title ?? ''} placeholder={when} onRename={onRename}>
            {s.title ? (
              <span className="row-name">{s.title}</span>
            ) : (
              <>
                <span>{formatDay(s.startedAt)}</span> <span className="muted">{formatTime(s.startedAt)}</span>
              </>
            )}
          </EditableTitle>
          {s.title && <span className="muted row-when">{when}</span>}
        </div>
        {(outcome || about) && (
          <div className="row-match">
            {outcome && <span className={`outcome ${outcome.tone}`}>{outcome.text}</span>}
            {about && <span className="row-about">{about}</span>}
          </div>
        )}
        <div className="row-meta">
          {s.status === 'recording' && <span className="tag recording">Recording</span>}
          {s.status === 'partial' && <span className="tag warn">Incomplete</span>}
          {s.durationSec !== null && <span>{formatClock(s.durationSec)}</span>}
          <span>{plural(s.markerCount, 'marker')}</span>
          {s.kept ? <span className="tag kept">Kept</span> : expiry && <span className={`tone-${expiry.tone}`}>{expiry.text}</span>}
        </div>
      </div>
      <button
        className={s.kept ? 'keep-toggle on' : 'keep-toggle'}
        title={s.kept ? 'Kept: click to let it expire' : 'Keep this recording'}
        aria-pressed={s.kept}
        onClick={(e) => {
          e.stopPropagation();
          onToggleKept();
        }}
      >
        <BookmarkIcon filled={s.kept} />
      </button>
    </li>
  );
}
