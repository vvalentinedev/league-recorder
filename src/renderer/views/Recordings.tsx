import { useCallback, useEffect, useMemo, useState } from 'react';
import type { LibrarySession, RecorderApi, StorageInfo } from '../../gui/protocol.js';
import type { ShortcutMap } from '../../shortcuts.js';
import { errorMessage, type BackendView } from '../backend';
import { EditableTitle } from '../components/EditableTitle';
import { expiryLabel, formatBytes, formatClock, formatDay, formatTime, plural } from '../format';
import { BookmarkIcon, FolderIcon, RefreshIcon } from '../icons';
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
  onOpenClips: () => void;
}

export function Recordings({ api, backend, shortcuts, onOpenClips }: Props) {
  const [sessions, setSessions] = useState<LibrarySession[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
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

  // Keep a valid selection: the chosen session if it still exists, else the newest one.
  const selected = sessions?.find((s) => s.id === selectedId) ?? visible[0] ?? null;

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

  return (
    <div className="recordings">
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

        <ul className="session-list">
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
              selected={selected?.id === s.id}
              onSelect={() => setSelectedId(s.id)}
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
        {selected ? (
          <Player
            key={selected.id}
            api={api}
            summary={selected}
            markerTick={backend.markerTick}
            shortcuts={shortcuts}
            onChange={replace}
            onOpenClips={onOpenClips}
            onDeleted={() => {
              setSelectedId(null);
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

function SessionRow({
  session: s,
  selected,
  onSelect,
  onToggleKept,
  onRename,
}: {
  session: LibrarySession;
  selected: boolean;
  onSelect: () => void;
  onToggleKept: () => void;
  onRename: (title: string) => Promise<void>;
}) {
  const expiry = s.expiresAt ? expiryLabel(s.expiresAt) : null;
  const when = `${formatDay(s.startedAt)} ${formatTime(s.startedAt)}`;
  return (
    <li className={selected ? 'session-row selected' : 'session-row'} onClick={onSelect}>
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
