# Summary
league-recorder is an application that automatically tracks, records and manages your League of Legends sessions. Every match produces a VOD that deletes itself after a week (the default; the user can change the period) unless the user decides to keep it.
league-recorder is divided into a background process that manages the recordings, and a GUI where you can watch and manually manage your recordings.

## Goals
- **Zero configuration**: install, play, and the match is recorded. No OBS install or setup on the user's side.
- **Highlight markers**: kills, objectives and other events are timestamped and shown on the video timeline.
- **Retention by default**: recordings are deleted after 48 hours or once they pass 50 GB, oldest first (both configurable). The user can mark any session as **Kept** to save it forever.
- **Background first**: lives in the system tray, starts at login, and opening the window is optional.
- **Light footprint**: OBS runs only while the League client is open. Recording uses the GPU's hardware encoder (NVENC / AMF / QuickSync, falling back to x264) with Low/Medium/High presets.
- **Playable and crash-safe**: records directly to hybrid/fragmented MP4. The file survives a crash and plays in the app without conversion.
- **Game audio only**: captures only `League of Legends.exe` audio (no Discord or music), with an optional separate mic track.
- **Manual bookmarks**: a global hotkey drops a marker on the timeline while you play.
- **Never lose a match**: after a crash, sessions that were cut off are recovered on the next start. A "Match saved" notification opens the player.

## Non-goals (v1)
- Video editing or exporting highlights. (Cutting a part of a recording into its own clip is in: see Clips in the README.)
- Cloud upload or sharing.
- macOS and Linux. Windows only, because of the portable OBS and Vanguard game capture. Mock mode still runs anywhere for development.

---

# Architecture
As stated above, league-recorder uses a Backend-Frontend architecture. Both live in **one Electron app**:

- The **Backend Core** runs inside Electron's main process.
- The **Frontend** is a React app running in a renderer (window) that can be opened and closed at any time.
- Closing the window never stops recording: the tray and the backend keep running.

```
┌──────────────────────────── Electron main process ─────────────────────────────┐
│                                                                                 │
│  App Shell (lifecycle, tray, login item, single instance, elevation)            │
│      │                                                                          │
│      ▼                                                                          │
│  ┌──────────────────────────── Backend Core (src/core) ──────────────────────┐  │
│  │                                                                           │  │
│  │  Game Detection ──events──► State Machine ──transitions──► Recording      │  │
│  │        ▲                         (pure)                   Orchestrator    │  │
│  │        │                                                    │      │      │  │
│  │        │                                                    ▼      ▼      │  │
│  │        │                                         OBS Controller  Media    │  │
│  │        │                                              │        Management │  │
│  │  Settings ── Event Bus / Logging ◄── everything       │          │        │  │
│  └────────┼──────────────────────────────────────────────┼──────────┼────────┘  │
│           │                        IPC handlers ▲        │          │           │
└───────────┼─────────────────────────────────────┼────────┼──────────┼───────────┘
            │ HTTPS :2999                         │        │ WS       │ fs + SQLite
            ▼                                     │        ▼          ▼
   LoL Live Client API                            │  Portable OBS   recordings/
                                                  │  (child proc)   library.db
                                    preload bridge (typed API)
                                                  │
                                       ┌──────────┴───────────┐
                                       │  Renderer (React)    │
                                       │  Dashboard · Library │
                                       │  Player · Settings   │
                                       └──────────────────────┘
```

**Why one process?** It's the simplest model that works, and it's what the app already does. The Backend Core has **no Electron imports**, so the same core also powers the CLI (`npm run poc`) and the tests. If crash isolation becomes a real problem later, the core can move into an Electron `utilityProcess` without being rewritten, because the IPC boundary is already a typed API.

---

## Backend
The Backend runs a variety of services that support the overall functioning of the application. We could think of it as the heart, or engine, of the whole thing.

Flow: **Game Detection** produces events → the **State Machine** decides the next state → the **Recording Orchestrator** carries out the side effects through the **OBS Controller** and **Media Management**. Every module reports to the **Event Bus**.

### Game Detection Service
Keeps track of whether a game started or ended, and of the general metadata a match produces.

| | |
|---|---|
| **Input** | LoL Live Client Data API (`https://127.0.0.1:2999/liveclientdata/*`), self-signed TLS |
| **Polling** | 1s while in game, 5s while idle (configurable) |
| **Process watcher** | Checks every few seconds for `LeagueClientUx.exe` / `League of Legends.exe` and emits `ClientOpened` / `ClientClosed`. The OBS Controller starts and stops on these. |
| **Emits** | `ClientOpened`, `ClientClosed`, `GameDetected`, `GameStart`, `Marker`, `GameEnd { result: 'Win' \| 'Lose' }`, `ClientGone` |
| **Collects** | champion, summoner, queue/mode, K/D/A, win/loss from `/liveclientdata/activeplayername`, `/playerlist`, `/gamestats`. This metadata is written into the session for the Library. |
| **Video-offset anchor** | At `RecordStarted`, store the wall-clock time and the game time. Every marker gets `videoTimeSec = gameTime − gameTimeAtRecordStart`, falling back to wall time. The Player timeline depends on this. |
| **TLS** | A dedicated HTTPS agent for `127.0.0.1:2999` that trusts Riot's root certificate (`riotgames.pem`). Never set `NODE_TLS_REJECT_UNAUTHORIZED` for the whole process. |
| **Current code** | `src/lol/client.ts`, `src/lol/poller.ts`, `src/lol/types.ts` (event types, `toHighlightType`) |
| **Target** | `src/core/lol/`. Add zod validation of Live Client responses (today plain casts), the process watcher, metadata collection, and the `ClientGone` event (today `phase=false`). |

### State Machine
Based on the events received from Game Detection (and the results reported back by the Orchestrator), it moves between these states: **IDLE, STARTING, RECORDING, STOPPING, FINALIZING, READY, ERROR**.

It's a **pure reducer**, `(state, event) → { state, effects[] }`, with no I/O. That makes every edge case unit-testable. It replaces the boolean flags (`recording`, `starting`, `pendingStop`) in `src/recorder.ts`.

| From | Event | To | Effect requested |
|---|---|---|---|
| IDLE | `GameDetected` / `GameStart` | STARTING | `obs.startRecord`, create session |
| STARTING | `RecordStarted` | RECORDING | flush buffered markers |
| STARTING | `GameEnd` / `ClientGone` | STARTING *(stopPending)* | stop once the start completes |
| STARTING | `StartFailed` | ERROR | — |
| RECORDING | `Marker` | RECORDING | append marker |
| RECORDING | `Bookmark` (hotkey) | RECORDING | append a `Manual` marker at the current game time |
| RECORDING | `GameEnd` | STOPPING | `obs.stopRecord` after `stopDelaySec` |
| RECORDING | `ClientGone` / `Shutdown` | STOPPING | `obs.stopRecord` now |
| RECORDING | `ObsLost` | ERROR | mark session `partial` |
| STOPPING | `RecordStopped(path)` | FINALIZING | hand video to Media Management |
| STOPPING | `StopFailed` | ERROR | mark session `partial` |
| FINALIZING | `Finalized` | READY | index session, notify GUI |
| READY | *(immediately)* | IDLE | — |
| READY / IDLE | `GameDetected` | STARTING | — |
| ERROR | `Recovered` (OBS back) | IDLE | — |

- All events go through **one serialized queue**: each event is fully handled, side effects included, before the next one. Async listeners can't overlap.
- `stopDelaySec` is a timer effect (`GameEnd` → wait → `StopTimerFired` → STOPPING). A new game arriving during the wait cancels it.
- Markers that arrive during STARTING are buffered (today's `pendingMarkers`).
- In ERROR, the OBS Controller tries to recover by itself. The GUI shows `lastError`.
- **Current code:** implicit in `src/recorder.ts`. **Target:** `src/core/state/machine.ts`.

### Recording Orchestrator
Tells the OBS Controller when and how to record, following the State Machine's instructions. It owns the **side effects** of each transition and feeds their results back to the machine as events (`RecordStarted`, `StopFailed`, …).

- Start and stop the recording. Each session gets its own OBS record directory.
- Buffer and append markers.
- After stop: wait until the video file stops growing, then hand it to Media Management (today `waitForStableFile` / `collectSessionVideo`).
- **Current code:** `src/recorder.ts`. **Target:** `src/core/orchestrator.ts`.

### OBS Controller
Manages a portable, headless instance of OBS.

| | |
|---|---|
| **Launch** | Spawns `vendor/obs-portable` with `--portable --minimize-to-tray`. Seeds the `League Recorder` scene collection and profile from `assets/obs/`. |
| **Connection** | WebSocket on `127.0.0.1:4455` (moves to the next port if busy), random password per launch |
| **Capture** | game capture → window capture → display capture fallback (game capture needs admin because of Vanguard) |
| **Lifecycle** | Spawned on `ClientOpened` so it's warm before champ select ends. Closed a short while after `ClientClosed`, unless a session is still active. |
| **Health** | Heartbeat. On disconnect: reconnect, then respawn, emitting `ObsLost` / `Recovered`. |
| **Encoding** | On first run, detect available hardware encoders (NVENC → AMF → QuickSync → x264) and write an Advanced-mode profile from the user's preset (Low 720p30 / Medium 1080p30 / High 1080p60). Format: hybrid/fragmented MP4. |
| **Audio** | Track 1: application audio capture of `League of Legends.exe` (Windows 10 2004+), falling back to desktop audio. Track 2 (optional): microphone. |
| **Monitor** | Chosen from `GetMonitorList` (primary by default, or the user's choice). Never hardcoded. |
| **Interface** | `IObsClient` (`startRecord`, `stopRecord`, `setRecordDirectory`, …), with a **mock** implementation for development and tests |
| **Current code** | `src/obs/manager.ts` (`startManagedObs`, `ensureSeeded`, `pickPort`, …), `src/obs/client.ts` |
| **Target** | `src/core/obs/`. Add the lifecycle, reconnect/respawn policy (today a not-ready retry only), encoder/preset profile generation, and the audio sources. |

### Media Management
Collects and manages the output media: organizing, indexing, serving it for viewing, deleting, and so on. It has four parts:

**1. Storage**: one folder per session, which is the **source of truth** (see [Data model](#data-model)).

**2. Library (SQLite index)**: `library.db` in the user data folder.
- Fast listing, filtering (champion, result, date, kept) and sorting for the GUI.
- **Rebuildable:** on boot it rescans `recordings/`, reconciles with the DB, and drops rows whose folder is gone. Deleting the DB loses nothing.

**3. Retention**:
- ✅ Done (2026-12-10): `src/core/media/storage.ts` (pure policy), `housekeeping.ts` (applies it), `src/gui/housekeeper.ts` (scheduling, warnings).
- Runs on boot, after each match is saved, before each recording starts, when the limits change, and every hour.
- Deletes sessions where `kept = false` and `endedAt + maxAgeHours < now` (default **48 h**), then the oldest non-kept sessions until they fit under `maxStorageGb` (default **50 GB**). Same model as Outplayed and Medal.
- **Never** touches kept sessions or the one being recorded. Tightening the limits in Settings asks before deleting.
- Disk space: warns when the next match may not fit, refuses to start under 2 GB free, stops a running recording under 2 GB.
- The GUI shows each session's expiry, a Keep toggle, and a usage bar.

**4. Post-processing (the FINALIZING step)**:
- Move the video into the session folder.
- Write the final `meta.json` (metadata, marker count, duration, status).
- No remux needed: hybrid/fragmented MP4 is already crash-safe and plays in Chromium.
- Generate a thumbnail (optional).

**5. Crash recovery**: runs on boot before Retention.
- Any session whose `meta.json` still says `recording` or `finalizing` is recovered: find its video (in the session folder or OBS's record path), mark it `partial`, rebuild `markerCount` from `markers.jsonl`, and index it.

- **Current code:** `src/store.ts`, `collectSessionVideo` in `src/recorder.ts`, `listSessions` in `src/gui/main.ts`. **Target:** `src/core/media/{storage,library,retention,finalize}.ts`.

### Settings Service
- One zod schema, with a `schemaVersion` and migrations.
- Loaded from and saved to `settings.json` in the user data folder.
- Changes are broadcast on the Event Bus. Modules that care (poll rates, retention) update live, and OBS-related changes restart the OBS Controller.
- **Current code:** `src/gui/settings.ts` (hand-written `sanitize`), `src/config.ts` (CLI flags). **Target:** `src/core/settings.ts`. CLI flags become overrides on top of it.

### Event Bus & Logging
- One typed event stream for the whole backend (state changes, markers, errors, logs).
- Consumers: the tray, the renderer (through IPC), and a rotating log file in the user data `logs/` folder.
- Replaces scattered `console.log` calls and the log buffer in `src/gui/service.ts`.

### App Shell (Electron main)
- Single-instance lock, tray icon and menu, launch at login, start hidden (`--background`).
- Game capture: only OBS runs as admin, through a scheduled task set up once with one UAC prompt (done: `src/obs/elevated.ts`). The app never runs elevated.
- Registers the IPC handlers and the `lr-media://` protocol.
- Creates the window on demand.
- **Global bookmark hotkey** (`globalShortcut`, configurable) → `Bookmark` event.
- **Notifications**: "Match saved · Ahri · Win · 31 min". Clicking opens the Player on that session. Errors that need action (e.g. "Restart as admin") also notify.
- **Paths**: OBS binaries and config go in `%LOCALAPPDATA%\league-recorder\obs` (copied from the app's resources on first run or after an update). Recordings default to `Videos\League Recorder`. Nothing is written next to the app's own files.
- **Security**: windows use `sandbox: true`. Every IPC argument is checked with zod. `shell.openPath` is only allowed inside the recordings folder.
- **Current code:** `src/gui/main.ts`. **Target:** `src/main/`.

---

## Frontend
A **React + Vite** app in the Electron renderer. It is a pure client of the backend: it holds no business logic and touches no files directly.

### Views
| View | Contents |
|---|---|
| **Dashboard** | Live state badge (IDLE / RECORDING / …), current game (champion, game time, live markers), OBS health, last error with a suggested fix (e.g. "Restart as admin") |
| **Library** | Session list/grid with thumbnail, champion, result, duration, date, expiry countdown, Keep toggle, delete. Filters and sort. |
| **Player** | `<video>` plus a **marker timeline**: icons by type, with manual bookmarks highlighted; clicking one jumps to it (with a few seconds of lead-in). Marker list on the side. Keep and delete actions. |
| **Settings** | Recording output folder, quality preset (Low/Medium/High), audio (game only / + mic), bookmark hotkey, retention days and disk cap, launch at login, notifications, OBS options (monitor, visible preview), advanced (poll rates, LoL URL, mock mode) |

### Technical notes
- **State:** a small store (Zustand or React context) fed by `onEvent`, with an initial snapshot from `getState()`.
- **Video:** served through the custom **`lr-media://`** protocol. It supports range requests for seeking, and only serves paths inside the recordings folder. The renderer never gets `file://` access.
- **Build:** Vite outputs to `dist/renderer/`, which the App Shell loads. In development it uses the Vite dev server with hot reload.

---

## IPC contract
A single typed API lives in `src/shared/api.ts`. The preload exposes exactly this API (`window.leagueRecorder`), with `contextIsolation: true`, `nodeIntegration: false` and `sandbox: true`. All arguments are validated with zod in the main process.

**Commands** (request → response):
| Channel | Purpose |
|---|---|
| `state:get` | Snapshot: machine state, OBS health, current session, last error |
| `recorder:start` / `recorder:stop` | Start/stop *watching* (not the recording itself, which is automatic) |
| `library:list(filter)` | Session summaries for the Library |
| `library:get(id)` | Full session: metadata + markers + media URL |
| `library:setKept(id, kept)` | Keep or release a session |
| `library:delete(id)` | Delete a session (refused while it's active) |
| `settings:get` / `settings:save` | Read and write settings |
| `app:openFolder` / `app:restartAsAdmin` / `app:showLogs` | Shell actions |

**Events** (main → renderer, push):
`state-changed`, `marker`, `session-ready`, `session-deleted`, `log`, `error`.

> The current `src/gui/protocol.ts` and `src/gui/preload.ts` already follow this pattern (a protocol file with zero runtime imports). The target moves them to `src/shared/` and `src/preload/`.

---

## Data model

### Session folder (source of truth)
```
recordings/
  2026-12-07T19-04-12-345Z/
    meta.json        # session metadata (below)
    markers.jsonl    # one marker per line, append-only (survives crashes)
    video.mp4        # hybrid/fragmented MP4 straight from OBS (no remux)
    thumb.jpg        # optional
```

`meta.json`:
```json
{
  "schemaVersion": 1,
  "id": "2026-12-07T19-04-12-345Z",
  "status": "ready",            // recording | finalizing | ready | partial
  "startedAt": "…", "endedAt": "…", "durationSec": 1834,
  "game": { "champion": "Ahri", "queue": "Ranked Solo", "result": "Win", "kda": [8, 2, 11] },
  "markerCount": 23,
  "video": "video.mp4",
  "kept": false
}
```
Today's `markers.json` (the full array, rewritten for every marker) is dropped in favor of `markers.jsonl` alone.

### SQLite index (`library.db`)
- `sessions(id PK, dir, status, started_at, ended_at, duration_sec, champion, queue, result, kills, deaths, assists, marker_count, video_path, kept, expires_at)`
- `markers(session_id FK, seq, game_time, video_time_sec, type, summary, manual)`, with an index on `(session_id, video_time_sec)`
- Driver: `node:sqlite` (Electron 45 ships Node 24.23, where `DatabaseSync` is available — verified). No native module to rebuild.
- `expires_at` is computed as `ended_at + retentionDays` and recomputed when the retention setting changes.

---

## Target source layout
```
src/
  core/                 # Backend Core — NO electron imports
    lol/                #   Game Detection
    obs/                #   OBS Controller (manager, client, mock)
    state/              #   State Machine (pure)
    orchestrator.ts     #   Recording Orchestrator
    media/              #   storage, library (SQLite), retention, finalize
    settings.ts         #   Settings Service
    events.ts           #   Event Bus + logger
    index.ts            #   BackendCore facade: start(), stop(), getState(), library, settings, onEvent
  main/                 # Electron App Shell: lifecycle, tray, IPC handlers, lr-media:// protocol
  preload/              # contextBridge → shared API
  renderer/             # React + Vite app
  shared/               # IPC API + protocol types (zero runtime imports)
  cli.ts                # `npm run poc` — the same BackendCore, no Electron
mock/                   # mock LoL server (+ fixtures)
assets/obs/             # seeded OBS profile + scene collection
vendor/obs-portable/    # fetched portable OBS (bundled in production)
```
`src/index.ts` (CLI wiring) and `src/gui/service.ts` (GUI wiring) duplicate the same setup today. Both are replaced by **`BackendCore`**.

---

## Cross-cutting concerns
- **Error handling:** every failure becomes a typed error with a code (e.g. `OBS_EXE_MISSING`, `OBS_WS_TIMEOUT`, already in `manager.ts`) and a user-facing hint. Errors move the machine to ERROR and the GUI shows them. Nothing fails silently.
- **Admin rights & Vanguard:** game capture needs elevation. Without it, the app falls back to window capture, then display capture, and the GUI offers to turn on game capture (Settings): OBS is copied to Program Files and a scheduled task runs it as admin; the app starts and ends the task without prompts.
- **Mock mode is first-class:** the mock LoL server plus mock OBS lets the whole pipeline run without League or OBS, on any OS.
- **Testing:**
  - Unit: the state machine transition table, retention with a fake clock, settings migrations, marker parsing.
  - Integration: BackendCore + mock LoL + mock OBS, a full match → a session that is `ready` and indexed.
  - Manual: a real match, with and without admin rights.
- **Packaging:** electron-builder (NSIS installer, per-user). Portable OBS and `assets/obs` ship as `extraResources` and are copied into `%LOCALAPPDATA%` on first run (see App Shell → Paths).
  - **MVP (2026-12-10):** before the installer, testers install a release tarball (`npm pack`, attached to a GitHub release) with `npm install -g <tarball URL>` and run `league-recorder`. A global install straight from git does not work: npm 11 links the package to its temporary clone, which it then deletes (`bin/league-recorder.js` starts Electron with the app folder). `prepare` builds on install; `files` ships only `bin/`, `dist/src/`, `dist/renderer/`, `assets/` and the doctor. OBS is installed on first use into `%LOCALAPPDATA%\league-recorder\obs` (`src/obs/install.ts`: pinned zip + SHA-256, or a copy of a checkout's `vendor/obs-portable`); recordings default to `Videos\League Recorder`; the main log goes to `%LOCALAPPDATA%\league-recorder\logs`. Issue #8 is fixed by this.

---

## Current state & gaps
How the code on the `gui` branch (as of 2026-12-07) lines up with this blueprint.

| Module | Fit | Reusable as-is / missing |
|---|---|---|
| OBS Controller | 🟢 | Reuse: `IObsClient` + `FakeObsClient`, `withNotReadyRetry` (`src/obs/client.ts`), `pickPort`, `waitForWsPort`, `ensureWsConfig`, error codes (`src/obs/manager.ts`). Missing: lifecycle, reconnect/respawn, encoder presets, audio. |
| Game Detection | 🟢 | Reuse: `LoLPoller` with its event deduplication by `EventID`, the event types in `src/lol/types.ts`, `LoLClient` (Riot-CA-pinned since step 0). Missing: process watcher, metadata, response validation. |
| Recording Orchestrator | 🟡 | `src/recorder.ts` already handles the tricky ordering (`pendingStop`, `pendingMarkers`, `waitForStableFile`, `collectSessionVideo`). It needs to become the effect runner behind the state machine. |
| State Machine | 🔴 | Implied by boolean flags in `recorder.ts`, with a second, separate copy of the state in `src/gui/service.ts`. |
| Media Management | 🔴 | `src/store.ts` writes the files; `listSessions` lives in `src/gui/main.ts`. No index, retention or recovery. |
| Settings | 🟡 | Two sources of truth: `src/config.ts` (CLI) and `src/gui/settings.ts` (hand-written `sanitize`). |
| Event Bus / Logging | 🟡 | `BackendService` log buffer plus `console.log` everywhere. |
| App Shell | 🟢 | Tray, single-instance lock, login item, game-capture task (admin OBS only), `--background` (`src/gui/main.ts`). Needs hardening. |
| IPC / preload | 🟢 | Zero-runtime-import `protocol.ts` and the preload's `withTimeout` are the right pattern. Needs validation. |
| Frontend | 🟢 | React + Vite renderer (`src/renderer/`): Recordings (list + Player with marker timeline), Settings, Log. Dashboard view not built yet. |
| Tooling | 🟢 | Since step 0: Electron 45, vitest, eslint, `npm run check`. |

### Known issues
1. **Session ID / state drift**: `service.ts` invents its own session ID with `sid()` (different from the folder `store.ts` creates) and sets `recording: true` on game detection, before OBS actually starts. A 3s OBS poll papers over it.
2. ✅ *(fixed in step 0)* **Hardcoded monitor**: `PINNED_MONITOR_ID` in `manager.ts` is one specific display's hardware ID, so the default monitor choice is wrong on every other machine.
3. **NVENC never enabled**: `ensureRecordingPath` only checks NVENC when the profile says `RecEncoder=nvenc`, but `assets/obs/.../basic.ini` ships with `x264`. Every recording is CPU-encoded.
4. **No marker → video offset**: markers only have `gameTime` and `wallTime`, and the recording start time isn't stored, so the Player can't seek to them correctly.
5. ✅ *(fixed in step 0)* **TLS off for the whole process**: `NODE_TLS_REJECT_UNAUTHORIZED=0` in `service.ts` and `index.ts`.
6. ✅ *(fixed in step 0)* **Unchecked IPC**: `session:open` passes a renderer-supplied path to `shell.openPath` (which also runs executables); `settings:save` isn't validated; no `sandbox: true`.
7. **Ordering**: `stopDelaySec` is ignored (`stopRecording` runs immediately on GameEnd), and async `EventEmitter` handlers let marker writes overlap.
8. **Paths break once installed**: `repoRoot()` / `findAppRoot()` put OBS and its config under the app folder (read-only under Program Files), and recordings default to `./recordings`.

---

## Roadmap
Ordered, so every step leaves the app working. "Done when" is the exit check.

**0. Foundations** — ✅ done (2026-12-07)
- Electron 28 → 45 (Node 24.23), vitest 5, eslint 10 + typescript-eslint, `npm run check`. zod 3 → 4 and `ws` 8.23 (both had high-severity advisories; `npm audit` is clean).
- #2: monitor chosen at runtime from OBS's own `monitor_id` list (`src/obs/monitor.ts`); the hardcoded id was removed from `manager.ts` and the scene asset.
- #5: `LoLClient` uses its own HTTPS agent pinned to Riot's root CA (`src/lol/riot-cert.ts`); certificate rejections are logged instead of silently meaning "not in game".
- #6: zod validation of renderer input (`src/gui/ipc-validate.ts`); `obsExe` and the OBS collection/profile/scene can no longer be set from the window; `session:open` limited to session folders; `sandbox: true`, navigation and new windows blocked.
- Also fixed: the dashboard script never ran (`renderer.js` is an ES module but was loaded as a classic script).
- Verified: 32 unit tests; the mock match through the CLI; the sandboxed GUI probed over DevTools (live state, markers, sessions, bad IPC rejected).
- Still to check on a real game: the Riot-signed certificate is accepted (only the rejection path can be tested locally).

**1. Core extraction**
- Create `src/core/` and move `lol/`, `obs/`, `recorder.ts`, `store.ts` into it.
- Add the `BackendCore` facade, which replaces the wiring in both `src/index.ts` and `src/gui/service.ts`.
- One zod Settings service replaces `config.ts` + `settings.ts`; CLI flags become overrides.
- *Done when:* `npm run poc` and the GUI both run the mock match through `BackendCore`, and `src/core` has no `electron` imports.

**2. State Machine + Orchestrator**
- A pure reducer (`src/core/state/machine.ts`) plus a serialized event queue.
- `recorder.ts` becomes `src/core/orchestrator.ts`.
- The video-offset anchor and `videoTimeSec` on markers.
- Fixes #1, #4, #7.
- *Done when:* the transition table has unit tests, and an integration test (mock LoL + mock OBS) produces a session with correct `videoTimeSec` values.

**3. OBS improvements**
- Encoder detection and presets in an Advanced-mode profile (fixes #3).
- Hybrid/fragmented MP4.
- Game-audio capture plus an optional mic track.
- Lifecycle tied to `ClientOpened` / `ClientClosed`; reconnect/respawn.
- Files: `src/core/obs/*`, `assets/obs/*`, plus the new `src/core/lol/process-watcher.ts`.
- *Done when:* a real match records on NVENC/AMF with only game audio, and OBS isn't running while League is closed.

**4. Media Management**
- The `meta.json` v1 + `markers.jsonl` format.
- The `node:sqlite` Library with rescan.
- ✅ Retention (with fake-clock tests).
- Crash recovery.
- Files: `src/core/media/*`.
- *Done when:* deleting `library.db` and restarting rebuilds it; an expired, non-kept session is removed; killing the app mid-match produces a `partial` session on the next start.

**5. React renderer** — 🟡 mostly done (2026-12-09), pulled ahead of steps 1–4
- ✅ Vite build in `src/renderer/` → `dist/renderer/`; `tsconfig.renderer.json`; react-hooks lint rules.
- ✅ Library + Player: session list (filter All/Kept/Not kept), `<video>` over `lr-media://` (`src/gui/media-protocol.ts`, range requests, serves only `video.*` inside a session folder named by id), marker timeline and table (seek with 3 s lead-in), Keep toggle, Show in folder, Delete (native confirm; refused for the active session).
- ✅ Settings and Log views. Live status and the start/stop toggle sit in the top bar.
- ✅ Session reads/writes live in `src/core/media/library.ts` (no Electron imports): `listSessions`, `getSession`, `setKept`, `deleteSession`. Markers come from `markers.jsonl` (crash-safe) with `markers.json` as fallback. `kept` is stored in `meta.json` and survives finalization. Expiry is computed from the `maxAgeHours` setting.
- Stopgap for #4: markers without `videoTimeSec` are placed at `wallTime − startedAt`.
- Still to do: the Dashboard view (current game, OBS health), thumbnails, and the Vite dev server with hot reload.
- *Done when:* a recorded session plays in the Player and clicking a marker seeks to the right moment. **Verified** with a real OBS recording (H.264/AAC MKV) and synthetic markers; the mock match flows live into the list.

**6. UX extras**
- Global bookmark hotkey, notifications, an event bus with rotating log files.
- *Done when:* the hotkey adds a `Manual` marker during a match, and the "Match saved" notification opens the Player.

**7. Packaging**
- electron-builder NSIS (per-user install); OBS copied into `%LOCALAPPDATA%` on first run (fixes #8).
- Auto-update is optional.
- *Done when:* the installed app records a real match on a clean machine with no repo checkout.

---

## Open questions
- **Clips:** done with ffmpeg downloaded on first use. Open: precise cuts (re-encode the lead-in) if keyframe starts bother people, and thumbnails for recordings too.
- **Hotkey:** which default key? It must not clash with common League keybinds (e.g. avoid F1–F5, Space, and the QWER/DF/1–7 keys).
- **Spectator & replays:** the Live Client API is also active while spectating or watching a `.rofl` replay. Record those, skip them, or mark them as such?
- **Game modes:** record TFT and Arena, or Summoner's Rift and ARAM only? Make it per-queue in Settings?
- **LCU API:** do we also want the League *client* API (champ select, post-game stats, match ID for later lookup), or is the Live Client API enough?
- **Disk cap:** should there be a default size limit, or only the age-based limit?
- **READY state:** should it stay visible (e.g. a "Last match saved" banner until the next game) or pass straight to IDLE?
- **Stop delay:** the code defaults to 0s (the README still says 15s), and `recorder.ts` currently stops immediately on GameEnd, ignoring `stopDelaySec`. What should the default be? A few seconds would capture the victory/defeat screen.
