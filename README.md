# league-recorder — backend POC (managed portable OBS only)

Auto-records League of Legends matches: watches the Live Client Data API, controls a bundled portable OBS via WebSocket, writes a session folder with highlight markers. No user OBS install or configuration needed.

## 1. Prereqs

- Node 18+
- Windows (portable OBS bundle) — mock mode works anywhere, no OBS needed
- Run as admin for reliable LoL game capture (Vanguard hook); window/display fallback otherwise

## 2. Install

```bash
npm install
npm run fetch:obs   # Windows: downloads pinned portable OBS 31.1.2 into vendor/obs-portable (ships with installer in production)
```

## 3. Test WITHOUT LoL or OBS (mock match, recommended first)

Terminal 1 — fake League client (scripted 70s match: GameStart → kills → GameEnd):

```bash
npm run mock:lol
```

Terminal 2 — recorder with fake OBS:

```bash
npm run poc -- --mock-obs --lol-url=http://127.0.0.1:2998 --stop-delay-sec=3
```

Expected: `GameStart detected` → `● START recording` → markers stream in → `GameEnd detected` → `■ STOP recording`. Output in `recordings/<timestamp>/markers.json`.

## 4. Managed portable OBS (automatic, no setup)

The app spawns its own hidden portable OBS (`vendor/obs-portable`, `--portable --minimize-to-tray`) with a pre-seeded `League Recorder` scene (game capture → window → display fallback), 1080p60 mkv profile (x264; NVENC detection lands in roadmap step 3), and random WebSocket password on `127.0.0.1:4455` (auto-bumps if busy). Recording path is patched to your `--out` dir on every launch.

```bash
npm run poc -- --mock-obs --lol-url=http://127.0.0.1:2998 --stop-delay-sec=3  # no OBS needed
# then managed portable OBS (real recording):
npm run poc -- --lol-url=http://127.0.0.1:2998 --stop-delay-sec=3
# as admin for game capture:
npm run poc:admin -- --lol-url=http://127.0.0.1:2998 --stop-delay-sec=3
```

If you see `[obs:managed] pid=...` then `[obs] connected`, the wiring is correct. Logs: `vendor/obs-portable/obs-managed.log` + `vendor/obs-portable/config/obs-studio/logs/`.

First verify the picture with a visible OBS window (check the game appears in preview, note which monitor it's on):

```bash
npm run poc -- --obs-visible --lol-url=http://127.0.0.1:2998 --stop-delay-sec=3
# wrong monitor in preview? pass --obs-monitor=1 (see monitors list in startup log)
```

## 5. Run against a real League match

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

## 6. Output format

```
recordings/2026-09-05T.../
  meta.json       # { id, startedAt, endedAt, markerCount, videoFile, kept? }
  video.mkv       # single session recording (moved here on stop)
  markers.json    # [{ seq, gameTime, wallTime, type, summary }]
  markers.jsonl   # one marker per line (tail-friendly)
```

OBS records into `--out` (set at runtime via WebSocket); on stop the file is moved into the session folder as `video.mkv` and linked from `meta.json`. Shutdown waits for the mux to finalize so Ctrl+C no longer loses the file.

## 7. Typecheck / build

```bash
npm run typecheck
npm run lint
npm test           # vitest unit tests
npm run check      # all three
npm run build
```

## 8. Desktop GUI (Electron, background-first)

Tray-first app: boots hidden, watches automatically, dashboard opens on demand.

```bash
npm run gui:dev   # build + open dashboard (dev)
npm run gui:bg    # build + run tray-only (background mode)
```

Behavior: single instance (second launch focuses dashboard), closing the window hides to tray, `Launch at login` setting uses `--background`, unelevated by default with `Restart as admin` tray item for game capture. Settings persist to the Electron `userData` folder.

The window is a React app (`src/renderer/`, built by Vite into `dist/renderer/`):

- **Recordings**: every session, newest first, with duration, marker count and when it expires. The bookmark button (or **Keep** in the player) marks a session as kept, which is saved as `"kept": true` in its `meta.json`. Recordings that aren't kept are deleted automatically 48 hours after the match, or sooner once they use more than 50 GB (oldest first). Both limits are in Settings; kept recordings are never deleted and don't count toward the limit. The bar under the list shows usage and free disk space.
- **Disk space**: before each match the app checks there's room for one (estimated from your past recordings). It warns when space runs low, skips matches when fewer than 2 GB are free, and stops a recording before the disk fills. For testing, `LR_FAKE_FREE_GB=3` (or a path to a file holding the number) fakes the free space.
- **Player**: plays the session video through the `lr-media://` protocol (range requests, so seeking works). The timeline and the marker table jump to an event with 3 s of lead-in. **Show in folder** and **Delete** (with a native confirmation) are next to it.
- **Settings** and **Log** replace the old dashboard cards.

Run the whole flow without League or OBS: set **Mock OBS** and Live Client URL `http://127.0.0.1:2998` in Settings, start `npm run mock:lol`, then **Start watching**.
