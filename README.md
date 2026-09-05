# league-recorder — backend POC

Auto-records League of Legends matches: watches the Live Client Data API, controls OBS via WebSocket, writes a session folder with highlight markers.

## 1. Prereqs

- Node 18+
- OBS Studio 28+ (only needed for real recording; mock mode needs nothing)

## 2. Install

```bash
npm install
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

## 4. Configure OBS (for real recording)

1. Open OBS → **Tools → WebSocket Server Settings**
2. Check **Enable WebSocket server** (port `4455`)
3. Check **Enable authentication** → set a password (e.g. `secret`) → Apply/OK
4. **Settings → Output → Recording**: set path, format `mp4` or `mkv`, encoder `NVENC`/`x264`
5. Create a Scene with **Game Capture** (capture League) or **Display Capture** as fallback
6. Keep OBS running

Test the connection:

```bash
npm run poc -- --mock-obs --lol-url=http://127.0.0.1:2998 --stop-delay-sec=3  # no OBS needed
# then real OBS:
npm run poc -- --obs-url=ws://localhost:4455 --obs-password=secret --lol-url=http://127.0.0.1:2998 --stop-delay-sec=3
```

If you see `[obs] connected`, the wiring is correct.

## 5. Run against a real League match

Play a match (or vs AI / custom), then:

```bash
npm run poc -- --obs-url=ws://localhost:4455 --obs-password=secret
```

Defaults: Live Client `https://127.0.0.1:2999`, polls every 1s in-game / 5s idle, stops 15s after GameEnd.

All CLI flags (`npm run poc -- --help`):

| Flag | Default | Meaning |
|---|---|---|
| `--obs-url` | `ws://localhost:4455` | OBS WebSocket URL |
| `--obs-password` | — | OBS password |
| `--mock-obs` | off | Fake OBS (testing) |
| `--lol-url` | `https://127.0.0.1:2999` | Live Client base URL |
| `--poll-ms` | `1000` | In-game poll interval |
| `--idle-poll-ms` | `5000` | Idle poll interval |
| `--stop-delay-sec` | `15` | Delay after GameEnd |
| `--out` | `./recordings` | Session output dir |

## 6. Output format

```
recordings/2026-09-05T.../
  meta.json       # { id, startedAt, endedAt, markerCount }
  markers.json    # [{ seq, gameTime, wallTime, type, summary }]
  markers.jsonl   # one marker per line (tail-friendly)
```

Video itself is written by OBS to its own recording path; `meta.json` will later link the two.

## 7. Typecheck / build

```bash
npm run typecheck
npm run build
```
