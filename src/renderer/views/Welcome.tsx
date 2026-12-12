// First-run welcome wizard: where recordings go, game capture, launch at
// login. The app doesn't start watching until it's finished; OBS downloads in
// the background meanwhile.
import { useEffect, useState, type ReactNode } from 'react';
import type { GameCaptureStatus, ObsSetupStatus, RecorderApi, SettingsData, SetupProgress, StorageInfo } from '../../gui/protocol.js';
import { errorMessage, type BackendView } from '../backend';
import { formatBytes } from '../format';

const STEPS = ['Welcome', 'Recordings', 'Game capture', 'Startup', 'Done'] as const;

const AGE_CHOICES: [number, string][] = [
  [24, '1 day'],
  [48, '2 days'],
  [24 * 7, '1 week'],
  [24 * 30, '30 days'],
];

export function Welcome({ api, backend, onDone }: { api: RecorderApi; backend: BackendView; onDone: () => void }) {
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState<SettingsData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const obs = useObsSetup(api, backend.setup);

  useEffect(() => {
    api
      .getSettings()
      .then(setDraft)
      .catch((err: unknown) => setError(errorMessage(err)));
  }, [api]);

  if (!draft) return <div className="welcome">{error ? <div className="inline-error">{error}</div> : null}</div>;

  const set = <K extends keyof SettingsData>(k: K, v: SettingsData[K]) => setDraft({ ...draft, [k]: v });

  /** Saves what this step changed, then moves on. */
  const next = async () => {
    setBusy(true);
    setError(null);
    try {
      if (step === 1 || step === 3) setDraft(await api.saveSettings(draft));
      setStep(step + 1);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const finish = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.finishSetup();
      onDone();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  let body: ReactNode;
  let action: ReactNode = (
    <button className="btn primary" disabled={busy} onClick={() => void next()}>
      Next
    </button>
  );

  switch (step) {
    case 0:
      body = (
        <>
          <h2>Welcome to League Recorder</h2>
          <p>
            League Recorder records your League of Legends matches by itself. Play as usual: each match is saved as a
            video, with markers for kills, objectives and other highlights.
          </p>
          <p className="muted">Setup takes about a minute. You can change everything later in Settings.</p>
        </>
      );
      action = (
        <button className="btn primary" onClick={() => setStep(1)}>
          Get started
        </button>
      );
      break;
    case 1:
      body = <RecordingsStep api={api} draft={draft} set={set} storage={backend.storage} />;
      break;
    case 2:
      body = <GameCaptureStep api={api} obs={obs} />;
      break;
    case 3:
      body = (
        <>
          <h2>Start with Windows</h2>
          <p className="muted">
            League Recorder can only record matches while it's running. Starting it with Windows means you never have to
            remember to open it. It starts quietly in the tray, next to the clock.
          </p>
          <label className="check">
            <input type="checkbox" checked={draft.launchAtLogin} onChange={(e) => set('launchAtLogin', e.target.checked)} />
            <span>
              Start League Recorder when I sign in to Windows
              <small>Recommended.</small>
            </span>
          </label>
        </>
      );
      break;
    default:
      body = <DoneStep api={api} obs={obs} draft={draft} />;
      action = (
        <button className="btn primary" disabled={busy} onClick={() => void finish()}>
          Start recording my matches
        </button>
      );
  }

  return (
    <div className="welcome">
      <div className="welcome-card">
        <ol className="welcome-steps" aria-label="Setup steps">
          {STEPS.map((name, i) => (
            <li key={name} className={i === step ? 'active' : i < step ? 'done' : ''} aria-current={i === step ? 'step' : undefined}>
              {name}
            </li>
          ))}
        </ol>
        <div className="welcome-body">{body}</div>
        {error && <div className="tone-danger">{error}</div>}
        <div className="welcome-actions">
          {step > 0 && (
            <button className="btn ghost" disabled={busy} onClick={() => (setStep(step - 1), setError(null))}>
              Back
            </button>
          )}
          {action}
        </div>
      </div>
    </div>
  );
}

function RecordingsStep({
  api,
  draft,
  set,
  storage,
}: {
  api: RecorderApi;
  draft: SettingsData;
  set: <K extends keyof SettingsData>(k: K, v: SettingsData[K]) => void;
  storage: StorageInfo | null;
}) {
  const browse = async () => {
    const dir = await api.pickFolder(draft.outDir).catch(() => null);
    if (dir) set('outDir', dir);
  };
  const ageKnown = AGE_CHOICES.some(([h]) => h === draft.maxAgeHours);
  return (
    <>
      <h2>Where should recordings go?</h2>
      <label className="field">
        <span className="field-label">Recordings folder</span>
        <div className="field-row">
          <input value={draft.outDir} onChange={(e) => set('outDir', e.target.value)} />
          <button className="btn" onClick={() => void browse()}>
            Browse…
          </button>
        </div>
        {storage && storage.freeBytes !== null && (
          <small>
            A match takes about {formatBytes(storage.matchBytes)}. The current folder's drive has {formatBytes(storage.freeBytes)} free.
          </small>
        )}
      </label>
      <p className="muted">
        To save space, recordings delete themselves after a while. Click the bookmark on a recording to keep it forever.
      </p>
      <div className="field-row">
        <label className="field">
          <span className="field-label">Delete recordings after</span>
          <select value={draft.maxAgeHours} onChange={(e) => set('maxAgeHours', Number(e.target.value))}>
            {!ageKnown && <option value={draft.maxAgeHours}>{draft.maxAgeHours} hours</option>}
            {AGE_CHOICES.map(([h, label]) => (
              <option key={h} value={h}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">Use at most (GB)</span>
          <input
            type="number"
            min={1}
            max={100000}
            value={Number.isFinite(draft.maxStorageGb) ? draft.maxStorageGb : ''}
            onChange={(e) => set('maxStorageGb', e.target.value === '' ? NaN : Number(e.target.value))}
          />
        </label>
      </div>
    </>
  );
}

function GameCaptureStep({ api, obs }: { api: RecorderApi; obs: ObsSetupStatus | null }) {
  const [status, setStatus] = useState<GameCaptureStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .getGameCapture()
      .then(setStatus)
      .catch((err: unknown) => setError(errorMessage(err)));
  }, [api]);

  const turnOn = async () => {
    setBusy(true);
    setError(null);
    try {
      setStatus(await api.setGameCapture(true));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (status && !status.supported) {
    return (
      <>
        <h2>Game capture</h2>
        <p className="muted">Game capture is only available on Windows. Click Next.</p>
      </>
    );
  }

  const downloading = obs !== null && !obs.installed;
  return (
    <>
      <h2>Record the game directly (recommended)</h2>
      <p>
        For a sharp, smooth video, League Recorder captures the game itself. Because of Riot's anti-cheat (Vanguard),
        the recorder needs admin rights to do that.
      </p>
      <p className="muted">
        Windows asks you once. After that it starts by itself without asking again. If you skip this, the app records the
        League window instead, and that video can come out black.
      </p>
      {status?.enabled ? (
        <p className="tone-kept">✓ Game capture is on.</p>
      ) : (
        <div className="save-bar">
          <button className="btn primary" disabled={busy || !status} onClick={() => void turnOn()}>
            Turn on game capture
          </button>
          {busy && (
            <span className="muted">
              {downloading ? 'Waiting for OBS to finish downloading, then Windows will ask…' : 'Waiting for Windows… click Yes on the admin prompt.'}
            </span>
          )}
          {!busy && <span className="muted">Or click Next to skip it for now (you can turn it on later in Settings).</span>}
        </div>
      )}
      {error && <div className="tone-danger">{error}</div>}
    </>
  );
}

function DoneStep({ api, obs, draft }: { api: RecorderApi; obs: ObsSetupStatus | null; draft: SettingsData }) {
  const [retrying, setRetrying] = useState(false);
  const failed = obs?.progress?.phase === 'error';
  const retry = async () => {
    setRetrying(true);
    await api.installObs().catch(() => undefined);
    setRetrying(false);
  };
  return (
    <>
      <h2>You're all set</h2>
      <ul className="welcome-list">
        <li>Play a match: it's recorded automatically, from loading screen to the end.</li>
        <li>
          Recordings are saved to <code>{draft.outDir}</code>.
        </li>
        <li>
          Closing this window keeps League Recorder running in the tray. Right-click its tray icon to quit.
          {draft.launchAtLogin && ' It starts with Windows.'}
        </li>
      </ul>
      {obs && !obs.installed && !failed && <ObsProgress progress={obs.progress} />}
      {failed && (
        <div className="tone-danger">
          Downloading OBS failed: {obs.progress?.error?.split('\n')[0]}{' '}
          <button className="link" disabled={retrying} onClick={() => void retry()}>
            {retrying ? 'Retrying…' : 'Try again'}
          </button>
        </div>
      )}
    </>
  );
}

function ObsProgress({ progress }: { progress: SetupProgress | null }) {
  const received = progress?.receivedBytes ?? 0;
  const total = progress?.totalBytes;
  const text =
    progress?.phase === 'extract'
      ? 'Unpacking OBS…'
      : progress?.phase === 'download'
        ? `Downloading OBS, the recording engine: ${formatBytes(received)}${total ? ` of ${formatBytes(total)}` : ''}`
        : 'Getting OBS, the recording engine, ready…';
  return (
    <div className="welcome-progress">
      <small>{text} You can finish now: recording starts as soon as it's ready.</small>
      {progress?.phase === 'download' && total ? (
        <div className="meter">
          <div style={{ width: `${Math.min(100, (received / total) * 100)}%` }} />
        </div>
      ) : null}
    </div>
  );
}

/** OBS install status, refreshed on every progress event. */
function useObsSetup(api: RecorderApi, progress: SetupProgress | null): ObsSetupStatus | null {
  const [status, setStatus] = useState<ObsSetupStatus | null>(null);
  useEffect(() => {
    let alive = true;
    api
      .getObsSetup()
      .then((s) => alive && setStatus(s))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [api, progress?.phase]);
  // Between refreshes, the live event is newer.
  return status && progress ? { ...status, progress } : status;
}
