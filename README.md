# League Recorder

Record your League of Legends matches

<img width="1919" height="1049" alt="league-recorder-v0 5 0" src="https://github.com/user-attachments/assets/69d4c6b3-fc6b-4d86-a989-d6aba76729c0" />

## Features
- Recordings include a Timeline of Events that highlight Kills, Deaths and Neutral Objectives.
- Create Clips with the Trim tool on the Video Player.
- Automatic Disk Space management: recordings over 48 hours or that surpass the delimited space limit are deleted (both parameters are user modifiable). 

## Install

Windows 10 or newer.

1. Download **[LeagueRecorderSetup.exe](https://github.com/vvalentinedev/league-recorder/releases/latest/download/LeagueRecorderSetup.exe)** and run it.
2. If Windows says *"Windows protected your PC"*, click **More info → Run anyway**. The installer isn't code-signed yet.
3. Follow the short setup wizard.

That's it. Play a match and it's recorded automatically.

## Good to know

- **Recordings** are saved to `Videos\League Recorder`. Click the bookmark on one to keep it forever.
- **Clips** are saved to `Videos\League Recorder Clips` and are never deleted.
- **Closing the window** keeps the app running in the tray, so it's ready for your next match.
- **Black recordings?** Turn on **Settings → Game capture**. Windows will ask for admin rights once.
- **Updating:** run the latest installer. Your settings and recordings stay.
- **Uninstalling:** *Windows Settings → Apps → League Recorder → Uninstall*. Your recordings stay.
- **Problems?** Tray icon → **Open logs folder**, and include the logs when you [open an issue](https://github.com/vvalentinedev/league-recorder/issues).

<details>
<summary>Install with npm instead</summary>

Needs [Node.js 22+](https://nodejs.org/). Use either npm or the installer, not both.

```powershell
npm install -g https://github.com/vvalentinedev/league-recorder/releases/latest/download/league-recorder.tgz
league-recorder
```

Run the same command again to update. `league-recorder --doctor` checks your install. To uninstall, turn off Game capture and Launch at login in Settings first, then run `npm uninstall -g league-recorder`.
</details>

## Development

See [DEVELOPMENT.md](DEVELOPMENT.md).
