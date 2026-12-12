import { useEffect, useState, type ReactNode } from 'react';
import type { GameCaptureStatus, RecorderApi, SettingsData } from '../../gui/protocol.js';
import { errorMessage } from '../backend';

type NumKey = { [K in keyof SettingsData]-?: SettingsData[K] extends number ? K : never }[keyof SettingsData];
type BoolKey = { [K in keyof SettingsData]-?: SettingsData[K] extends boolean ? K : never }[keyof SettingsData];
type StrKey = 'outDir' | 'lolBaseUrl';

export function SettingsView({ api }: { api: RecorderApi }) {
  const [saved, setSaved] = useState<SettingsData | null>(null);
  const [draft, setDraft] = useState<SettingsData | null>(null);
  const [status, setStatus] = useState<{ text: string; error: boolean } | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api
      .getSettings()
      .then((s) => {
        setSaved(s);
        setDraft(s);
      })
      .catch((err: unknown) => setStatus({ text: errorMessage(err), error: true }));
  }, [api]);

  if (!draft || !saved) return <div className="page">{status ? <div className="inline-error">{status.text}</div> : 'Loading…'}</div>;

  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const set = <K extends keyof SettingsData>(k: K, v: SettingsData[K]) => {
    setDraft({ ...draft, [k]: v });
    setStatus(null);
  };

  const text = (k: StrKey) => <input value={draft[k]} onChange={(e) => set(k, e.target.value)} />;
  const num = (k: NumKey, min?: number, max?: number) => (
    <input
      type="number"
      min={min}
      max={max}
      value={Number.isFinite(draft[k]) ? draft[k] : ''}
      onChange={(e) => set(k, e.target.value === '' ? NaN : Number(e.target.value))}
    />
  );
  const check = (k: BoolKey, label: string, hint?: string) => (
    <label className="check">
      <input type="checkbox" checked={draft[k]} onChange={(e) => set(k, e.target.checked)} />
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
    </label>
  );

  const save = async () => {
    setSaving(true);
    try {
      const next = await api.saveSettings(draft);
      setSaved(next);
      setDraft(next);
      setStatus({ text: 'Saved. Recorder changes apply the next time watching starts.', error: false });
    } catch (err) {
      setStatus({ text: errorMessage(err), error: true });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="page settings">
      <GameCapture api={api} />

      <Section title="Recordings">
        <Field label="Recordings folder">
          <div className="field-row">
            {text('outDir')}
            <button
              className="btn"
              onClick={(e) => {
                e.preventDefault(); // inside a <label>: don't focus the input instead
                void api.pickFolder(draft.outDir).then((dir) => dir && set('outDir', dir), () => undefined);
              }}
            >
              Browse…
            </button>
          </div>
        </Field>
        <div className="field-row">
          <Field label="Delete recordings after (hours)" hint="Counted from the end of the match.">
            {num('maxAgeHours', 1, 8760)}
          </Field>
          <Field label="Storage limit (GB)" hint="Over the limit, the oldest recordings are deleted first.">
            {num('maxStorageGb', 1, 100000)}
          </Field>
        </div>
        <small>Recordings you keep are never deleted and don't count toward the limit. Changes apply right away.</small>
        <Field label="Stop delay after the match ends (seconds)">{num('stopDelaySec', 0, 300)}</Field>
      </Section>

      <Section title="App">
        {check('autoStartWatching', 'Start watching when the app opens')}
        {check('launchAtLogin', 'Launch at login', 'Starts in the tray without opening this window.')}
      </Section>

      <Section title="Advanced">
        <Field label="Live Client URL">{text('lolBaseUrl')}</Field>
        <div className="field-row">
          <Field label="OBS WebSocket port">{num('obsPort', 1024, 65535)}</Field>
          <Field label="Monitor (-1 = primary)">{num('obsMonitor', -1, 32)}</Field>
        </div>
        <div className="field-row">
          <Field label="In-game poll (ms)">{num('inGamePollMs', 200, 60000)}</Field>
          <Field label="Idle poll (ms)">{num('outOfGamePollMs', 500, 120000)}</Field>
        </div>
        {check('obsVisible', 'Show the OBS window', 'Useful to check what is being captured.')}
        {check('mockObs', 'Mock OBS', 'For development: nothing is actually recorded.')}
      </Section>

      <div className="save-bar">
        <button className="btn primary" disabled={!dirty || saving} onClick={() => void save()}>
          Save
        </button>
        <button className="btn ghost" disabled={!dirty || saving} onClick={() => (setDraft(saved), setStatus(null))}>
          Discard changes
        </button>
        {status && <span className={status.error ? 'tone-danger' : 'muted'}>{status.text}</span>}
      </div>
    </div>
  );
}

function GameCapture({ api }: { api: RecorderApi }) {
  const [status, setStatus] = useState<GameCaptureStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);

  useEffect(() => {
    api
      .getGameCapture()
      .then(setStatus)
      .catch((err: unknown) => setNote({ text: errorMessage(err), error: true }));
  }, [api]);

  if (!status?.supported) return null;

  const change = async (enabled: boolean) => {
    setBusy(true);
    setNote(null);
    try {
      setStatus(await api.setGameCapture(enabled));
      setNote({ text: enabled ? 'Game capture is on.' : 'Game capture is off.', error: false });
    } catch (err) {
      setNote({ text: errorMessage(err), error: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section title="Game capture">
      {status.enabled ? (
        <p className="muted">
          On: OBS runs as admin from <code>{status.obsDir}</code> and captures the game directly.
          {status.outdated && ' This copy of OBS is out of date: update it to match the app.'}
        </p>
      ) : (
        <p className="muted">
          Off: OBS records the League window or the whole screen, which can come out black. Capturing the game
          directly needs OBS to run as admin. Turning this on asks Windows for permission once and copies OBS to{' '}
          <code>{status.obsDir}</code>; after that it starts without asking.
        </p>
      )}
      <div className="save-bar">
        {status.enabled ? (
          <>
            {status.outdated && (
              <button className="btn primary" disabled={busy} onClick={() => void change(true)}>
                Update OBS
              </button>
            )}
            <button className="btn" disabled={busy} onClick={() => void change(false)}>
              Turn off
            </button>
          </>
        ) : (
          <button className="btn primary" disabled={busy} onClick={() => void change(true)}>
            Turn on game capture
          </button>
        )}
        {busy && <span className="muted">Waiting for Windows… accept the admin prompt.</span>}
        {!busy && note && <span className={note.error ? 'tone-danger' : 'muted'}>{note.text}</span>}
      </div>
    </Section>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="section">
      <h3>{title}</h3>
      <div className="section-body">{children}</div>
    </section>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}
