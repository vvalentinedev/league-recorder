# League Recorder

Record your League of Legends matches

<img width="1919" height="1049" alt="league-recorder-v0 5 0" src="https://github.com/user-attachments/assets/69d4c6b3-fc6b-4d86-a989-d6aba76729c0" />

## Features
- Recordings include a Timeline of Events that highlight Kills, Deaths and Neutral Objectives.
- Create Clips with the Trim tool on the Video Player.
- Automatic Disk Space management: recordings over 48 hours or that surpass the delimited space limit are deleted (both parameters are user modifiable). 

## Install

Needs Windows 10 (1803) or newer.

1. Download **[LeagueRecorderSetup.exe](https://github.com/vvalentinedev/league-recorder/releases/latest/download/LeagueRecorderSetup.exe)** (always the latest release) and run it.
2. If Windows says *"Windows protected your PC"*, click **More info → Run anyway**. The installer isn't code-signed yet, so Windows doesn't recognize it.
3. Click through the installer. It asks who to install for and where (the defaults are fine), and adds League Recorder to the Start menu and the desktop.
4. When it finishes, League Recorder opens a short welcome wizard: where to save recordings and how long to keep them, game capture, and starting with Windows.

Meanwhile the app downloads OBS Studio 31.1.2 (about 180 MB, checked against the release's SHA-256) into `%LOCALAPPDATA%\league-recorder\obs`. After that, play a match: it's recorded automatically.

- **Recordings** go to `Videos\League Recorder` (change it in the wizard or Settings). Recordings you don't keep are deleted 48 hours after the match, or sooner once they pass 50 GB, oldest first. Click the bookmark to keep one.
- **Clips**: in a recording, press **Clip** (or `C`), drag the clip's edges on the timeline and **Create clip**. Clips are saved as MP4s in `Videos\League Recorder Clips`, apart from the recordings, and are never deleted automatically. The first clip downloads ffmpeg (about 30 MB).
- **Tray:** closing the window keeps the app running in the tray. Use the tray icon to reopen or quit it. **Launch at login** starts it in the tray (on by default; change it in the wizard or Settings).
- **Game capture:** Capturing League directly needs OBS to run as admin; without it OBS records the window or the screen, which can come out black. Turn it on in the welcome wizard or **Settings → Game capture**: Windows asks for admin rights once, OBS is copied to `C:\Program Files\League Recorder OBS` (only admins can change it) and a scheduled task, *League Recorder OBS*, runs it as admin from then on. The app itself never runs as admin. (Older versions used `C:\Program Files\League Recorder`; Settings then offers **Update OBS**, which moves it.)
- **Problems?** Logs are in `%LOCALAPPDATA%\league-recorder\logs` (tray menu → **Open logs folder**). With npm, `league-recorder --doctor` checks the install and lists where files are kept.
- **Update:** download and run the latest LeagueRecorderSetup.exe; your settings stay.
- **Uninstall:** *Settings → Apps → Installed apps → League Recorder → Uninstall*. This removes the app, its OBS, logs, settings and Launch at login. If game capture is on, Windows asks for admin rights once more to remove the scheduled task and the Program Files copy. Your recordings stay where they are.

### Install with npm (alternative)

For people who already use [Node.js 22+](https://nodejs.org/):

```powershell
npm install -g https://github.com/vvalentinedev/league-recorder/releases/latest/download/league-recorder.tgz
league-recorder
```

(The link always installs the latest release. Installing straight from the repository, `npm install -g github:...`, does not work: npm's global install of a git package that needs building links to a temporary folder that it then deletes.) The first run adds **League Recorder** to the Start menu. `league-recorder --help` lists the other options (`--background` starts in the tray only).

Use either npm or Setup.exe, not both: they share settings and the same Launch at login entry. To switch to Setup.exe, run `npm uninstall -g league-recorder`, delete the Start menu shortcut, then run the installer.

- **Update:** run the same `npm install -g` command again.
- **Uninstall:** in Settings, first turn off game capture (that removes the task and the Program Files copy; it needs admin, so `npm uninstall` can't do it) and Launch at login. Then `npm uninstall -g league-recorder`, and delete the Start menu shortcut, `%LOCALAPPDATA%\league-recorder` and `%APPDATA%\league-recorder` (your recordings stay where they are).

## Development

### Your checkout and an installed copy stay apart

You can keep the installed app running while you work on this one: a source checkout (recognised by `tsconfig.json`, which neither the npm package nor Setup.exe contains) runs as a **dev build**, with its own:

| | Installed app | Dev build |
|---|---|---|
| Settings | `%APPDATA%\league-recorder` | `%APPDATA%\league-recorder-dev` |
| OBS, its scenes and profile, ffmpeg, logs | `%LOCALAPPDATA%\league-recorder` | `%LOCALAPPDATA%\league-recorder-dev` |
| Game capture task and folder | `League Recorder OBS` | `League Recorder OBS (dev)` |
| Recordings (default) | `Videos\League Recorder` | `Videos\League Recorder (dev)` |
| Clips (default) | `Videos\League Recorder Clips` | `Videos\League Recorder (dev) Clips` |
| Single-instance lock, notifications id | `league-recorder` | `league-recorder-dev` |

A dev build never writes the Start menu shortcut or the launch-at-login entry, and its window and tray say "(dev)". The first dev run shows the welcome wizard and sets up its own OBS. `npm run gui:doctor` prints which profile it sees. `LEAGUE_RECORDER_PROFILE=dev` or `=installed` overrides the detection (the tests run as `installed`, to test what ships).

Both copies still watch the same League client: if both are watching during a real match, both record it. Test with the mock match below, or stop watching in one of them.

The CLI (`npm run poc`) never touches the installed app: it uses `vendor/obs-portable` and `./recordings`.

### 1. Prereqs

- Node 22+
- Windows for real recording; mock mode works anywhere, no OBS needed
- Run as admin for reliable LoL game capture (Vanguard hook); window/display fallback otherwise

### 2. Install

```bash
npm install         # also builds (the prepare script)
npm run fetch:obs   # Windows: downloads portable OBS 31.1.2 into vendor/obs-portable for the CLI
```

The GUI keeps its own OBS in `%LOCALAPPDATA%\league-recorder-dev\obs` (a dev build, see above); in a checkout with `vendor/obs-portable` it copies that instead of downloading.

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
  meta.json       # { id, startedAt, endedAt, markerCount, videoFile, kept?, title? }
  video.mkv       # single session recording (moved here on stop)
  markers.json    # [{ seq, gameTime, wallTime, type, summary }]
  markers.jsonl   # one marker per line (tail-friendly)
```

OBS records into `--out` (set at runtime via WebSocket); on stop the file is moved into the session folder as `video.mkv` and linked from `meta.json`. Shutdown waits for the mux to finalize so Ctrl+C no longer loses the file.

Clips live in their own folder (Settings → Clips folder), one folder per clip:

```
League Recorder Clips/2026-12-13T10-00-00-000Z/
  meta.json   # { id, title, createdAt, status, startSec, endSec, source: { sessionId, startedAt, title }, markers }
  clip.mp4    # the cut, stream-copied from the recording (no re-encode)
  thumb.jpg   # a frame from the middle of the clip
```

A clip copies what it shows (markers, where it came from) out of the recording, so it outlives it.

### 7. Typecheck / build

```bash
npm run typecheck
npm run lint
npm test           # vitest unit tests
npm run check      # all three
npm run build
npm run dist       # Windows: release/LeagueRecorderSetup.exe (electron-builder + NSIS)
```

`npm run dist` stages the app in `.stage/` without electron (electron-builder refuses it as a dependency, and the npm package needs it there), then packages it with `electron-builder.yml`. `installer/installer.nsh` adds the uninstall clean-up. ### Releasing

1. Bump `version` in `package.json`, commit and push.
2. On GitHub, create a release with the tag `v<version>` (for example `v0.2.0`) and publish it.
3. The **Release** workflow (`.github/workflows/release.yml`) builds on a Windows runner, runs `npm run check`, and attaches `LeagueRecorderSetup.exe`, `league-recorder.tgz` and `league-recorder-<version>.tgz` to the release in about 10 minutes. The README's download links expect those exact names.

The workflow stops if the tag doesn't match `package.json`. To rebuild an existing release's files, run the workflow by hand from the Actions tab and give it the tag. It doesn't run on ordinary pushes.

### 8. Desktop GUI (Electron, background-first)

Tray-first app: boots hidden, watches automatically, dashboard opens on demand.

```bash
npm run gui:dev   # build + open dashboard (dev)
npm run gui:bg    # build + run tray-only (background mode)
```

Behavior: single instance (second launch focuses dashboard), closing the window hides to tray, `Launch at login` setting registers `electron.exe <app folder> --background` under `HKCU\...\Run`, never elevated itself: game capture runs only OBS as admin through the scheduled task (`src/obs/elevated.ts`). Settings persist to `%APPDATA%\league-recorder\settings.json`; the main-process log goes to `%LOCALAPPDATA%\league-recorder\logs\main.log` (a dev build: `league-recorder-dev`, see above).

**Publishing a release** (what testers install): `npm pack` builds the app and writes `league-recorder-<version>.tgz` (about 150 kB: only the built app, assets and the doctor). Bump `version` in `package.json`, then attach the file to a GitHub release twice: as is, and copied to `league-recorder.tgz`, the name the install link (`releases/latest/download/league-recorder.tgz`) asks for. For example:

```powershell
npm pack
Copy-Item league-recorder-0.2.0.tgz league-recorder.tgz
gh release create v0.2.0 league-recorder-0.2.0.tgz league-recorder.tgz --title v0.2.0 --notes "..."
```

The link follows GitHub's *latest* release, so mark test builds as pre-releases (`--prerelease`) to keep them off it.

To try the packaged install without touching your global npm: `npm pack`, then `npm install -g --prefix <some folder> <the .tgz>` and run `<some folder>\league-recorder.cmd`. That copy runs as the installed app and shares its files with any installed copy: quit that one first, or set `LEAGUE_RECORDER_PROFILE=dev`.

The window is a React app (`src/renderer/`, built by Vite into `dist/renderer/`):

- **Recordings**: every session, newest first, with duration, marker count and when it expires. The bookmark button (or **Keep** in the player) marks a session as kept, which is saved as `"kept": true` in its `meta.json`. Recordings that aren't kept are deleted automatically 48 hours after the match, or sooner once they use more than 50 GB (oldest first). Both limits are in Settings; kept recordings are never deleted and don't count toward the limit. The bar under the list shows usage and free disk space.
- **Disk space**: before each match the app checks there's room for one (estimated from your past recordings). It warns when space runs low, skips matches when fewer than 2 GB are free, and stops a recording before the disk fills. For testing, `LR_FAKE_FREE_GB=3` (or a path to a file holding the number) fakes the free space.
- **Player**: plays the session video through the `lr-media://` protocol (range requests, so seeking works). The timeline and the marker table jump to an event with 3 s of lead-in. The zoom buttons under the timeline (or `-` / `=`, `0` for the whole video, Ctrl + wheel) show part of the video across the timeline; the wheel and the strip below then move along it. **Show in folder** and **Delete** (with a native confirmation) are next to it. **Theater mode** (the screen button at the right of the bar under the timeline, or `T`) hides the recordings or clips list and the header above the video (title, buttons, expiry) so the video gets the whole width; it's remembered between launches. Double-click a recording's or clip's name to rename it.
- **Clips**: **Clip** (`C`) puts a range around the playhead; drag its edges or body, or set them at the playhead (`I` / `O`). **Create clip** queues it and you can keep working: `src/gui/clipper.ts` cuts clips one at a time with ffmpeg (`-ss` before `-i`, `-c copy`, so a clip starts on the keyframe at or before the chosen start: a little longer than asked, never shorter), then grabs a thumbnail. ffmpeg is downloaded on the first clip into `%LOCALAPPDATA%\league-recorderfmpeg`, pinned and checked by SHA-256 like OBS. A recording can't be deleted (by you or the storage limits) while a clip is being cut from it.
- **Shortcuts**: every player shortcut can be changed in Settings → Keyboard shortcuts (`src/shortcuts.ts` has the actions and defaults). They don't fire while you type in a text box.
- **Settings** and **Log** replace the old dashboard cards.

Run the whole flow without League or OBS: set **Mock OBS** and Live Client URL `http://127.0.0.1:2998` in Settings, start `npm run mock:lol`, then **Start watching**.
