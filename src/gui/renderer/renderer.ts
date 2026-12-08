import type { GuiApi } from '../preload.js';
import type { ServiceGuiEvent, ServiceState } from '../service.js';
import type { GuiSettings } from '../settings.js';

declare global {
  interface Window {
    leagueRecorder: GuiApi;
  }
}

const api = window.leagueRecorder;
const el = (id: string): HTMLElement => {
  const n = document.getElementById(id);
  if (!n) throw new Error(`missing #${id}`);
  return n;
};

let state: ServiceState | null = null;
let settings: GuiSettings | null = null;

function renderState(): void {
  if (!state) return;
  const box = el('status');
  const text = el('statusText');
  let cls = 'idle';
  let label = 'Idle';
  if (state.recording) {
    cls = 'recording';
    label = '● Recording';
  } else if (state.inGame) {
    cls = 'ingame';
    label = 'In game';
  } else if (state.running) {
    cls = 'watching';
    label = 'Watching';
  }
  box.className = `status ${cls}`;
  text.textContent = state.lastError ? `${label} — error` : label;
  (el('btnToggle') as HTMLButtonElement).textContent = state.running ? 'Stop watching' : 'Start watching';
  el('meta').textContent =
    `LoL ${state.lolUrl} · OBS ${state.obsConnected ? 'connected' : 'disconnected'} · session ${state.sessionId ?? '—'}` +
    (state.lastError ? ` · error: ${state.lastError.split('\n')[0]}` : '');
  const warn = el('warn');
  if (state.elevatedNote) {
    warn.hidden = false;
    warn.textContent = state.elevatedNote;
  } else {
    warn.hidden = true;
  }
}

function pushLog(e: ServiceGuiEvent): void {
  const log = el('log');
  const line = `[${e.at.slice(11, 19)}] ${e.kind}: ${e.message}\n`;
  log.textContent += line;
  const lines = (log.textContent ?? '').split('\n');
  if (lines.length > 300) log.textContent = lines.slice(-300).join('\n');
  log.scrollTop = log.scrollHeight;
}

function renderMarkers(): void {
  void api.getMarkers().then((markers) => {
    const tb = el('markers');
    tb.innerHTML = '';
    for (const m of markers.slice(-30).reverse()) {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td>${m.seq}</td><td>${Math.floor(m.gameTime)}s</td><td>${m.type}</td><td></td>`;
      tr.lastElementChild!.textContent = m.summary;
      tb.appendChild(tr);
    }
  });
}

async function refreshSessions(): Promise<void> {
  const list = await api.listSessions();
  const tb = el('sessions');
  tb.innerHTML = '';
  for (const s of list) {
    const tr = document.createElement('tr');
    const id = document.createElement('td');
    id.textContent = s.id;
    const mc = document.createElement('td');
    mc.textContent = String(s.markerCount);
    const vf = document.createElement('td');
    vf.textContent = s.videoFile ? 'yes' : '—';
    const btn = document.createElement('td');
    const b = document.createElement('button');
    b.textContent = 'Open';
    b.onclick = () => void api.openSession(s.dir);
    btn.appendChild(b);
    tr.append(id, mc, vf, btn);
    tb.appendChild(tr);
  }
}

function fillSettings(): void {
  if (!settings) return;
  const form = el('settings') as HTMLFormElement;
  for (const [k, v] of Object.entries(settings)) {
    const input = form.elements.namedItem(k) as HTMLInputElement | null;
    if (!input) continue;
    if (input.type === 'checkbox') input.checked = Boolean(v);
    else input.value = v === undefined || v === null ? '' : String(v);
  }
}

function showBootError(message: string): void {
  el('statusText').textContent = `Error: ${message}`;
  const warn = el('warn');
  warn.hidden = false;
  warn.textContent = `Dashboard failed to start: ${message} — open DevTools (F12) for details.`;
}

async function boot(): Promise<void> {
  if (!window.leagueRecorder) {
    showBootError('bridge missing (preload failed to load)');
    return;
  }
  try {
    await bootInner();
  } catch (err) {
    showBootError((err as Error).message);
  }
}

async function bootInner(): Promise<void> {
  settings = await api.getSettings();
  fillSettings();
  state = await api.getState();
  renderState();
  for (const e of await api.getLogs()) pushLog(e);
  renderMarkers();
  await refreshSessions();

  api.onEvent((e) => {
    if (e.kind === 'state' && e.data) {
      state = e.data as ServiceState;
      renderState();
      return;
    }
    pushLog(e);
    if (e.kind === 'marker' || e.kind === 'game-start' || e.kind === 'game-end' || e.kind === 'phase') {
      renderMarkers();
      void api.getState().then((s) => {
        state = s;
        renderState();
      });
      if (e.kind === 'game-end') void refreshSessions();
    }
  });

  (el('btnToggle') as HTMLButtonElement).onclick = async () => {
    (el('btnToggle') as HTMLButtonElement).disabled = true;
    try {
      state = state?.running ? await api.stop() : await api.start();
      renderState();
    } catch (err) {
      const warn = el('warn');
      warn.hidden = false;
      warn.textContent = `Action failed: ${(err as Error).message}`;
    } finally {
      (el('btnToggle') as HTMLButtonElement).disabled = false;
    }
  };
  (el('btnSessions') as HTMLButtonElement).onclick = () => void refreshSessions();
  (el('btnOpenFolder') as HTMLButtonElement).onclick = () => void api.openRecordings();

  (el('settings') as HTMLFormElement).onsubmit = async (ev) => {
    ev.preventDefault();
    if (!settings) return;
    const form = ev.target as HTMLFormElement;
    const get = (n: string): string => (form.elements.namedItem(n) as HTMLInputElement)?.value ?? '';
    const checked = (n: string): boolean => (form.elements.namedItem(n) as HTMLInputElement)?.checked ?? false;
    const num = (n: string, fb: number): number => {
      const v = Number(get(n));
      return Number.isFinite(v) ? v : fb;
    };
    settings = {
      ...settings,
      lolBaseUrl: get('lolBaseUrl') || settings.lolBaseUrl,
      outDir: get('outDir') || settings.outDir,
      obsPort: num('obsPort', settings.obsPort),
      obsMonitor: num('obsMonitor', settings.obsMonitor),
      inGamePollMs: num('inGamePollMs', settings.inGamePollMs),
      outOfGamePollMs: num('outOfGamePollMs', settings.outOfGamePollMs),
      stopDelaySec: num('stopDelaySec', settings.stopDelaySec),
      mockObs: checked('mockObs'),
      obsVisible: checked('obsVisible'),
      autoStartWatching: checked('autoStartWatching'),
      launchAtLogin: checked('launchAtLogin'),
    };
    settings = await api.saveSettings(settings);
    fillSettings();
    el('saved').textContent = 'saved ✓';
    setTimeout(() => (el('saved').textContent = ''), 2000);
  };
}

void boot();
