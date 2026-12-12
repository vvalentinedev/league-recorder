# League Recorder

Records your League of Legends matches automatically, with markers for kills, objectives and other highlights. It runs in the system tray, watches the League Live Client API, and drives its own hidden copy of OBS: you don't need to install or set up OBS.

<img width="1259" height="773" alt="league-recorder" src="https://github.com/user-attachments/assets/953abe82-fede-4753-974b-5cc871a527cf" />

## Install

Needs Windows 10 (1803) or newer and [Node.js 22+](https://nodejs.org/).

```powershell
npm install -g https://github.com/vvalentinedev/league-recorder/releases/latest/download/league-recorder.tgz
league-recorder
```

(The link always installs the latest release. Installing straight from the repository, `npm install -g github:...`, does not work: npm's global install of a git package that needs building links to a temporary folder that it then deletes.)

The first time it starts watching, the app downloads OBS Studio 31.1.2 (about 180 MB, checked against the release's SHA-256) into `%LOCALAPPDATA%\league-recorder\obs`. After that, play a match: it's recorded automatically.

- **Recordings** go to `Videos\League Recorder` (change it in Settings). Recordings you don't keep are deleted 48 hours after the match, or sooner once they pass 50 GB, oldest first. Click the bookmark to keep one.
- **Tray:** closing the window keeps the app running in the tray. Use the tray icon to reopen or quit it. The first run adds **League Recorder** to the Start menu and turns on **Launch at login** (it starts in the tray; turn it off in Settings).
- **Game capture:** Capturing League directly needs OBS to run as admin; without it OBS records the window or the screen, which can come out black. Turn on **Settings → Game capture**: Windows asks for admin rights once, OBS is copied to `C:\Program Files\League Recorder` (only admins can change it) and a scheduled task, *League Recorder OBS*, runs it as admin from then on. The app itself never runs as admin.
- **Problems?** Run `league-recorder --doctor`, which checks the install and lists where files are kept. Logs are in `%LOCALAPPDATA%\league-recorder\logs`.
- **Update:** run the same `npm install -g` command again. **Uninstall:** in Settings, first turn off game capture (that removes the task and the Program Files copy; it needs admin, so `npm uninstall` can't do it) and Launch at login. Then `npm uninstall -g league-recorder`, and delete the Start menu shortcut, `%LOCALAPPDATA%\league-recorder` and `%APPDATA%\league-recorder` (your recordings stay where they are).

`league-recorder --help` lists the other options (`--background` starts in the tray only).

## Development

### 1. Prereqs

- Node 22+
- Windows for real recording; mock mode works anywhere, no OBS needed
- Run as admin for reliable LoL game capture (Vanguard hook); window/display fallback otherwise

### 2. Install

```bash
npm install         # also builds (the prepare script)
npm run fetch:obs   # Windows: downloads portable OBS 31.1.2 into vendor/obs-portable for the CLI
```

The GUI keeps its own OBS in `%LOCALAPPDATA%\league-recorder\obs`; in a checkout with `vendor/obs-portable` it copies that instead of downloading.

### 3. Test WITHOUT LoL or OBS (mock match, recommended first)

Terminal 1 — fake League client (scripted 70s match: GameStart → kills → GameEnd):

```bash
npm run mock:lol
```

Terminal 2 — recorder with fake OBS:

```bash
npm run poc -- --mock-obs --lol-url=http://127.0.0.1:2998 --stop-delay-sec=3
```

Expected: `GameStart detected` → `● START recording` → markers stream in → `GameEnd detected` → `■ STOP recording`. Output in `recordings/<timestamp>/markers.json`.

### 4. Managed portable OBS (automatic, no setup)

The app spawns its own hidden portable OBS (`vendor/obs-portable`, `--portable --minimize-to-tray`) with a pre-seeded `League Recorder` scene (game capture → window → display fallback), 1080p60 mkv profile (x264; NVENC detection lands in roadmap step 3), and random WebSocket password on `127.0.0.1:4455` (auto-bumps if busy). Recording path is patched to your `--out` dir on every launch.

```bash
npm run poc -- --mock-obs --lol-url=http://127.0.0.1:2998 --stop-delay-sec=3  # no OBS needed
# then managed portable OBS (real recording):
npm run poc -- --lol-url=http://127.0.0.1:2998 --stop-delay-sec=3
# as admin for game capture:
npm run poc:admin -- --lol-url=http://127.0.0.1:2998 --stop-delay-sec=3
```

If you see `[obs:managed] pid=...` then `[obs] connected`, the wiring is correct. Logs: `<OBS folder>/obs-managed.log` + `<OBS folder>/config/obs-studio/logs/` (the CLI's OBS folder is `vendor/obs-portable`, the GUI's is `%LOCALAPPDATA%\league-recorder\obs`).

First verify the picture with a visible OBS window (check the game appears in preview, note which monitor it's on):

```bash
npm run poc -- --obs-visible --lol-url=http://127.0.0.1:2998 --stop-delay-sec=3
# wrong monitor in preview? pass --obs-monitor=1 (see monitors list in startup log)
```

### 5. Run against a real League match

Play a match (or vs AI / custom), then (elevated):

```bash
npm run poc:admin
```

Defaults: Live Client `https://127.0.0.1:2999`, polls every 1s in-game / 5s idle, stops 15s after GameEnd.

All CLI flags (`npm run poc -- --help`):

| Flag | Default | Meaning |
|---|---|---|
| `--obs-port` | `4455` | Portable OBS WebSocket port (auto-bumps if busy) |
| `--obs-exe` | bundled exe | Override portable exe (debug only) |
| `--obs-monitor` | `-1` (auto) | Monitor index for display fallback |
| `--obs-visible` | off | Show OBS window (preview check) instead of hidden tray |
| `--mock-obs` | off | Fake OBS (testing) |
| `--lol-url` | `https://127.0.0.1:2999` | Live Client base URL |
| `--poll-ms` | `1000` | In-game poll interval |
| `--idle-poll-ms` | `5000` | Idle poll interval |
| `--stop-delay-sec` | `15` | Delay after GameEnd |
| `--out` | `./recordings` | Session output dir |

### 6. Output format

```
recordings/2026-09-05T.../
  meta.json       # { id, startedAt, endedAt, markerCount, videoFile, kept? }
  video.mkv       # single session recording (moved here on stop)
  markers.json    # [{ seq, gameTime, wallTime, type, summary }]
  markers.jsonl   # one marker per line (tail-friendly)
```

OBS records into `--out` (set at runtime via WebSocket); on stop the file is moved into the session folder as `video.mkv` and linked from `meta.json`. Shutdown waits for the mux to finalize so Ctrl+C no longer loses the file.

### 7. Typecheck / build

```bash
npm run typecheck
npm run lint
npm test           # vitest unit tests
npm run check      # all three
npm run build
```

### 8. Desktop GUI (Electron, background-first)

Tray-first app: boots hidden, watches automatically, dashboard opens on demand.

```bash
npm run gui:dev   # build + open dashboard (dev)
npm run gui:bg    # build + run tray-only (background mode)
```

Behavior: single instance (second launch focuses dashboard), closing the window hides to tray, `Launch at login` setting registers `electron.exe <app folder> --background` under `HKCU\...\Run`, never elevated itself: game capture runs only OBS as admin through the scheduled task (`src/obs/elevated.ts`). Settings persist to `%APPDATA%\league-recorder\settings.json`; the main-process log goes to `%LOCALAPPDATA%\league-recorder\logs\main.log`.

**Publishing a release** (what testers install): `npm pack` builds the app and writes `league-recorder-<version>.tgz` (about 150 kB: only the built app, assets and the doctor). Bump `version` in `package.json`, then attach the file to a GitHub release twice: as is, and copied to `league-recorder.tgz`, the name the install link (`releases/latest/download/league-recorder.tgz`) asks for. For example:

```powershell
npm pack
Copy-Item league-recorder-0.2.0.tgz league-recorder.tgz
gh release create v0.2.0 league-recorder-0.2.0.tgz league-recorder.tgz --title v0.2.0 --notes "..."
```

The link follows GitHub's *latest* release, so mark test builds as pre-releases (`--prerelease`) to keep them off it.

To try the packaged install without touching your global npm: `npm pack`, then `npm install -g --prefix <some folder> <the .tgz>` and run `<some folder>\league-recorder.cmd`.

The window is a React app (`src/renderer/`, built by Vite into `dist/renderer/`):

- **Recordings**: every session, newest first, with duration, marker count and when it expires. The bookmark button (or **Keep** in the player) marks a session as kept, which is saved as `"kept": true` in its `meta.json`. Recordings that aren't kept are deleted automatically 48 hours after the match, or sooner once they use more than 50 GB (oldest first). Both limits are in Settings; kept recordings are never deleted and don't count toward the limit. The bar under the list shows usage and free disk space.
- **Disk space**: before each match the app checks there's room for one (estimated from your past recordings). It warns when space runs low, skips matches when fewer than 2 GB are free, and stops a recording before the disk fills. For testing, `LR_FAKE_FREE_GB=3` (or a path to a file holding the number) fakes the free space.
- **Player**: plays the session video through the `lr-media://` protocol (range requests, so seeking works). The timeline and the marker table jump to an event with 3 s of lead-in. **Show in folder** and **Delete** (with a native confirmation) are next to it.
- **Settings** and **Log** replace the old dashboard cards.

Run the whole flow without League or OBS: set **Mock OBS** and Live Client URL `http://127.0.0.1:2998` in Settings, start `npm run mock:lol`, then **Start watching**.
