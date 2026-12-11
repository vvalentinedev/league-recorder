import { useEffect, useState } from 'react';
import type { RecorderApi, ServiceGuiEvent, ServiceState, SetupProgress, StorageInfo } from '../gui/protocol.js';

declare global {
  interface Window {
    leagueRecorder?: RecorderApi;
  }
}

/** The preload bridge; undefined if the preload failed to load. */
export const bridge: RecorderApi | undefined = window.leagueRecorder;

export interface BackendView {
  state: ServiceState | null;
  /** Recordings usage and free disk space; pushed after every check. */
  storage: StorageInfo | null;
  /** First-run OBS install progress, while it runs (or its error). */
  setup: SetupProgress | null;
  logs: ServiceGuiEvent[];
  /** Bumps when sessions were created, finalized or a match ended: refetch the library. */
  libraryTick: number;
  /** Bumps on every live marker. */
  markerTick: number;
  bootError: string | null;
}

const MAX_LOGS = 500;

export function useBackend(api: RecorderApi): BackendView {
  const [state, setState] = useState<ServiceState | null>(null);
  const [storage, setStorage] = useState<StorageInfo | null>(null);
  const [setup, setSetup] = useState<SetupProgress | null>(null);
  const [logs, setLogs] = useState<ServiceGuiEvent[]>([]);
  const [libraryTick, setLibraryTick] = useState(0);
  const [markerTick, setMarkerTick] = useState(0);
  const [bootError, setBootError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const off = api.onEvent((e) => {
      if (e.kind === 'state') {
        if (e.data) setState(e.data as ServiceState);
        return;
      }
      if (e.kind === 'setup') {
        const p = e.data as SetupProgress;
        setSetup(p.phase === 'done' ? null : p);
        return;
      }
      if (e.kind === 'storage') {
        if (e.data) setStorage(e.data as StorageInfo);
        return;
      }
      if (e.kind === 'library' || e.kind === 'game-end') setLibraryTick((t) => t + 1);
      if (e.kind === 'marker') setMarkerTick((t) => t + 1);
      setLogs((prev) => (prev.length >= MAX_LOGS ? [...prev.slice(-MAX_LOGS + 1), e] : [...prev, e]));
    });
    Promise.all([api.getState(), api.getLogs(), api.getStorage()])
      .then(([s, l, st]) => {
        if (!alive) return;
        setState(s);
        setStorage((prev) => prev ?? st);
        setLogs(l.filter((e) => e.kind !== 'state' && e.kind !== 'storage').slice(-MAX_LOGS));
      })
      .catch((err: Error) => alive && setBootError(err.message));
    return () => {
      alive = false;
      off();
    };
  }, [api]);

  return { state, storage, setup, logs, libraryTick, markerTick, bootError };
}

export function errorMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  // ipcRenderer.invoke wraps main-process errors: "Error invoking remote method 'x': Error: msg"
  return msg.replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '');
}
