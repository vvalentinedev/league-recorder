import { useCallback, useEffect, useState } from 'react';
import type { RecorderApi, ServiceState, SetupProgress, StorageInfo } from '../gui/protocol.js';
import { DEFAULT_SHORTCUTS, comboFromEvent, sanitizeShortcuts, type ShortcutMap } from '../shortcuts.js';
import { isTyping, type Theater } from './components/MediaPlayer';
import { formatBytes } from './format';
import { bridge, errorMessage, useBackend } from './backend';
import { stepView, type View } from './nav';
import { Clips } from './views/Clips';
import { LogView } from './views/LogView';
import { Recordings } from './views/Recordings';
import { SettingsView } from './views/SettingsView';
import { Welcome } from './views/Welcome';

export function App() {
  if (!bridge) {
    return <div className="fatal">The app's bridge to the recorder did not load (preload failed). Open DevTools (F12) for details.</div>;
  }
  return <Shell api={bridge} />;
}

function statusOf(s: ServiceState | null): { label: string; tone: string } {
  if (!s) return { label: 'Connecting…', tone: 'idle' };
  if (s.recording) return { label: 'Recording', tone: 'recording' };
  if (s.inGame) return { label: 'In game', tone: 'ingame' };
  if (s.running) return { label: 'Watching for matches', tone: 'watching' };
  return { label: 'Not watching', tone: 'idle' };
}

function SetupBanner({ setup }: { setup: SetupProgress }) {
  const { phase, receivedBytes = 0, totalBytes } = setup;
  const text =
    phase === 'download'
      ? `Downloading OBS for recording (first run): ${formatBytes(receivedBytes)}${totalBytes ? ` of ${formatBytes(totalBytes)}` : ''}`
      : phase === 'extract'
        ? 'Unpacking OBS…'
        : 'Copying OBS…';
  return (
    <div className="banner info">
      <span>{text}</span>
      {phase === 'download' && totalBytes ? (
        <div className="meter banner-meter">
          <div style={{ width: `${Math.min(100, (receivedBytes / totalBytes) * 100)}%` }} />
        </div>
      ) : null}
    </div>
  );
}

function diskNote(s: StorageInfo | null): { text: string; tone: 'warn' | 'danger' } | null {
  if (!s || s.freeBytes === null) return null;
  const free = formatBytes(s.freeBytes);
  if (s.level === 'critical') {
    return { text: `The recordings drive is almost full (${free} free). Matches won't be recorded until you free up space.`, tone: 'danger' };
  }
  if (s.level === 'low') {
    return { text: `Low disk space: ${free} free, and a match takes about ${formatBytes(s.matchBytes)}.`, tone: 'warn' };
  }
  if (s.limitExceedsDisk) {
    return {
      text: `The ${formatBytes(s.maxStorageBytes)} storage limit is more than the drive has free (${free}). The drive may fill up before old recordings are deleted.`,
      tone: 'warn',
    };
  }
  return null;
}

const THEATER_KEY = 'theaterMode';

/** Theater mode, remembered between launches (a view preference, so it stays in the window's storage). */
function useTheater(): Theater {
  const [on, setOn] = useState(() => {
    try {
      return localStorage.getItem(THEATER_KEY) === '1';
    } catch {
      return false;
    }
  });
  const toggle = useCallback(() => {
    setOn((was) => {
      try {
        localStorage.setItem(THEATER_KEY, was ? '0' : '1');
      } catch {
        // Not saved: it still applies until the window closes.
      }
      return !was;
    });
  }, []);
  return { on, toggle };
}

function Shell({ api }: { api: RecorderApi }) {
  const backend = useBackend(api);
  const { state } = backend;
  const [view, setView] = useState<View>('recordings');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [hideElevated, setHideElevated] = useState(false);
  const [hiddenDiskNote, setHiddenDiskNote] = useState<string | null>(null);
  /** null until settings load; false shows the welcome wizard. */
  const [setupDone, setSetupDone] = useState<boolean | null>(null);
  const [shortcuts, setShortcuts] = useState<ShortcutMap>(DEFAULT_SHORTCUTS);
  const theater = useTheater();
  // Closing the window only hides it to the tray: pause whatever is playing.
  useEffect(
    () =>
      api.onWindowHidden(() => {
        for (const v of document.querySelectorAll('video')) v.pause();
      }),
    [api],
  );
  useEffect(() => {
    api
      .getSettings()
      .then((s) => {
        setSetupDone(s.setupDone !== false);
        setShortcuts(sanitizeShortcuts(s.shortcuts));
      })
      .catch(() => setSetupDone(true)); // the dashboard shows the error
  }, [api]);
  // Switching sections works anywhere. This listens in the bubble phase, after the
  // player's handler and the settings' key recorder (which stop or claim the keys they use).
  useEffect(() => {
    if (!setupDone) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isTyping(e.target)) return;
      const combo = comboFromEvent(e);
      if (!combo) return;
      const dir = combo === shortcuts.prevSection ? -1 : combo === shortcuts.nextSection ? 1 : 0;
      if (!dir) return;
      e.preventDefault();
      setView((v) => stepView(v, dir));
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setupDone, shortcuts]);
  const disk = diskNote(backend.storage);
  const status = statusOf(state);

  const toggleWatching = async () => {
    setBusy(true);
    setActionError(null);
    try {
      if (state?.running) await api.stop();
      else await api.start();
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const tabs: [View, string][] = [
    ['recordings', 'Recordings'],
    ['clips', 'Clips'],
    ['settings', 'Settings'],
    ['log', 'Log'],
  ];

  const lastError = actionError ?? backend.bootError ?? state?.lastError?.split('\n')[0] ?? null;

  if (setupDone === null) return <div className="app" />;
  if (!setupDone) return <Welcome api={api} backend={backend} onDone={() => setSetupDone(true)} />;

  return (
    <div className="app">
      <header className="topbar">
        <span className="brand">League Recorder</span>
        <nav className="tabs">
          {tabs.map(([id, label]) => (
            <button key={id} className={view === id ? 'tab active' : 'tab'} onClick={() => setView(id)}>
              {label}
              {id === 'clips' && Object.keys(backend.clipJobs).length > 0 && <span className="tab-badge" title="Clips being made" />}
            </button>
          ))}
        </nav>
        <div className="topbar-right">
          <span className={`status ${status.tone}`}>
            <span className="dot" />
            {status.label}
          </span>
          <button className="btn" disabled={busy || !state} onClick={() => void toggleWatching()}>
            {state?.running ? 'Stop watching' : 'Start watching'}
          </button>
        </div>
      </header>

      {lastError && <div className="banner danger">{lastError}</div>}
      {state?.elevatedNote && !hideElevated && (
        <div className="banner warn">
          <span>{state.elevatedNote}</span>
          <button className="link" onClick={() => setView('settings')}>
            Settings
          </button>
          <button className="link" onClick={() => setHideElevated(true)}>
            Dismiss
          </button>
        </div>
      )}

      {backend.setup && backend.setup.phase !== 'error' && <SetupBanner setup={backend.setup} />}
      {disk && hiddenDiskNote !== disk.text && (
        <div className={`banner ${disk.tone}`}>
          <span>{disk.text}</span>
          <button className="link" onClick={() => setView('settings')}>
            Storage settings
          </button>
          {disk.tone === 'warn' && (
            <button className="link" onClick={() => setHiddenDiskNote(disk.text)}>
              Dismiss
            </button>
          )}
        </div>
      )}

      <main className="content">
        {view === 'recordings' && <Recordings api={api} backend={backend} shortcuts={shortcuts} theater={theater} onOpenClips={() => setView('clips')} />}
        {view === 'clips' && <Clips api={api} backend={backend} shortcuts={shortcuts} theater={theater} />}
        {view === 'settings' && <SettingsView api={api} onSaved={(s) => setShortcuts(sanitizeShortcuts(s.shortcuts))} />}
        {view === 'log' && <LogView logs={backend.logs} />}
      </main>
    </div>
  );
}
