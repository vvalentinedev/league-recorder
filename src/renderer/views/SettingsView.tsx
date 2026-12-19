import { useEffect, useState, type ReactNode } from 'react';
import type { FolderPurpose, GameCaptureStatus, RecorderApi, SettingsData } from '../../gui/protocol.js';
import {
  DEFAULT_SHORTCUTS,
  SHORTCUTS,
  actionsFor,
  comboFromEvent,
  comboLabel,
  sanitizeShortcuts,
  type ShortcutAction,
  type ShortcutMap,
} from '../../shortcuts.js';
import { errorMessage } from '../backend';
import { Kbd } from '../components/Kbd';

type NumKey = { [K in keyof SettingsData]-?: SettingsData[K] extends number ? K : never }[keyof SettingsData];
type BoolKey = { [K in keyof SettingsData]-?: SettingsData[K] extends boolean ? K : never }[keyof SettingsData];
type StrKey = 'outDir' | 'clipsDir' | 'lolBaseUrl';

export function SettingsView({ api, onSaved }: { api: RecorderApi; onSaved?: (s: SettingsData) => void }) {
  const [saved, setSaved] = useState<SettingsData | null>(null);
  const [draft, setDraft] = useState<SettingsData | null>(null);
  const [status, setStatus] = useState<{ text: string; error: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const [version, setVersion] = useState<string | null>(null);

  useEffect(() => {
    api
      .getVersion()
      .then(setVersion)
      .catch(() => undefined);
  }, [api]);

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

  const shortcuts = sanitizeShortcuts(draft.shortcuts);
  const conflicts = SHORTCUTS.some((s) => actionsFor(shortcuts, shortcuts[s.action]).length > 1);

  const folderField = (k: 'outDir' | 'clipsDir', purpose: FolderPurpose) => (
    <div className="field-row">
      {text(k)}
      <button
        className="btn"
        onClick={(e) => {
          e.preventDefault(); // inside a <label>: don't focus the input instead
          void api.pickFolder(draft[k], purpose).then((dir) => dir && set(k, dir), () => undefined);
        }}
      >
        Browse…
      </button>
    </div>
  );

  const save = async () => {
    if (conflicts) {
      setStatus({ text: 'Two actions share a shortcut: change one of them first.', error: true });
      return;
    }
    setSaving(true);
    try {
      const next = await api.saveSettings(draft);
      setSaved(next);
      setDraft(next);
      onSaved?.(next);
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
        <Field label="Recordings folder">{folderField('outDir', 'recordings')}</Field>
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

      <Section title="Clips">
        <Field
          label="Clips folder"
          hint="Clips are never deleted automatically and don't count toward the storage limit. Clips already made stay in the old folder when you change this."
        >
          {folderField('clipsDir', 'clips')}
        </Field>
      </Section>

      <ShortcutsSection shortcuts={shortcuts} onChange={(next) => set('shortcuts', next)} />

      <Section title="App">
        {check('autoStartWatching', 'Start watching when the app opens')}
        {check('launchAtLogin', 'Launch at login', 'Starts in the tray without opening this window.')}
        {version && <p className="muted">League Recorder version {version}</p>}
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

function ShortcutsSection({ shortcuts, onChange }: { shortcuts: ShortcutMap; onChange: (s: ShortcutMap) => void }) {
  /** The action waiting for a key press. */
  const [recording, setRecording] = useState<ShortcutAction | null>(null);

  // While recording, the next key press (with its modifiers) becomes the shortcut. Esc cancels.
  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.code === 'Escape' && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        setRecording(null);
        return;
      }
      const combo = comboFromEvent(e);
      if (!combo) return; // a lone modifier: wait for the key
      onChange({ ...shortcuts, [recording]: combo });
      setRecording(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [recording, shortcuts, onChange]);

  const groups = [...new Set(SHORTCUTS.map((s) => s.group))];
  const isDefault = SHORTCUTS.every((s) => shortcuts[s.action] === DEFAULT_SHORTCUTS[s.action]);

  return (
    <Section title="Keyboard shortcuts">
      <small>
        These work in the player (recordings and clips), and the App ones anywhere, except while typing in a text box.
        Click a shortcut, then press the new keys.
      </small>
      {groups.map((g) => (
        <div key={g} className="shortcut-group">
          <div className="shortcut-group-title">{g}</div>
          {SHORTCUTS.filter((s) => s.group === g).map((s) => {
            const combo = shortcuts[s.action];
            const clash = actionsFor(shortcuts, combo).filter((a) => a !== s.action);
            const clashLabel = clash.map((a) => SHORTCUTS.find((x) => x.action === a)?.label).join(', ');
            return (
              <div key={s.action} className="shortcut-row">
                <span className="shortcut-label">
                  {s.label}
                  {clash.length > 0 && <small className="tone-danger">Also used for: {clashLabel}</small>}
                </span>
                <button
                  className={`shortcut-key${recording === s.action ? ' recording' : ''}${clash.length ? ' clash' : ''}`}
                  onClick={() => setRecording(recording === s.action ? null : s.action)}
                  title="Click, then press the new shortcut"
                >
                  {recording === s.action ? 'Press keys… (Esc to cancel)' : combo ? <Kbd combo={combo} /> : <span className="muted">Not set</span>}
                </button>
                <button
                  className="icon-btn"
                  title="Remove this shortcut"
                  disabled={!combo}
                  onClick={() => onChange({ ...shortcuts, [s.action]: '' })}
                >
                  ×
                </button>
                <button
                  className="icon-btn"
                  title={`Back to the default (${comboLabel(DEFAULT_SHORTCUTS[s.action])})`}
                  disabled={combo === DEFAULT_SHORTCUTS[s.action]}
                  onClick={() => onChange({ ...shortcuts, [s.action]: DEFAULT_SHORTCUTS[s.action] })}
                >
                  ↺
                </button>
              </div>
            );
          })}
        </div>
      ))}
      <div>
        <button className="btn ghost" disabled={isDefault} onClick={() => onChange({ ...DEFAULT_SHORTCUTS })}>
          Reset all shortcuts
        </button>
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
