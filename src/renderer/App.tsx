import { useState } from 'react';
import type { RecorderApi, ServiceState, StorageInfo } from '../gui/protocol.js';
import { formatBytes } from './format';
import { bridge, errorMessage, useBackend } from './backend';
import { LogView } from './views/LogView';
import { Recordings } from './views/Recordings';
import { SettingsView } from './views/SettingsView';

type View = 'recordings' | 'settings' | 'log';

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

function Shell({ api }: { api: RecorderApi }) {
  const backend = useBackend(api);
  const { state } = backend;
  const [view, setView] = useState<View>('recordings');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [hideElevated, setHideElevated] = useState(false);
  const [hiddenDiskNote, setHiddenDiskNote] = useState<string | null>(null);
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
    ['settings', 'Settings'],
    ['log', 'Log'],
  ];

  const lastError = actionError ?? backend.bootError ?? state?.lastError?.split('\n')[0] ?? null;

  return (
    <div className="app">
      <header className="topbar">
        <span className="brand">League Recorder</span>
        <nav className="tabs">
          {tabs.map(([id, label]) => (
            <button key={id} className={view === id ? 'tab active' : 'tab'} onClick={() => setView(id)}>
              {label}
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
          <button className="link" onClick={() => setHideElevated(true)}>
            Dismiss
          </button>
        </div>
      )}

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
        {view === 'recordings' && <Recordings api={api} backend={backend} />}
        {view === 'settings' && <SettingsView api={api} />}
        {view === 'log' && <LogView logs={backend.logs} />}
      </main>
    </div>
  );
}
