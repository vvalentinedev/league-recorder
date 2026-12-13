// Install check: `league-recorder --doctor` (or `npm run gui:doctor` in a checkout).
// Reports what's missing with a fix, and where the app keeps its files.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statfsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const isWin = process.platform === 'win32';
let ok = true;

function report(pass, label, detail, fix) {
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${detail ? `: ${detail}` : ''}`);
  if (!pass) {
    ok = false;
    if (fix) console.log(`      -> ${fix}`);
  }
}
const info = (label, detail) => console.log(`INFO  ${label}: ${detail}`);

console.log(`[doctor] league-recorder in ${root}`);
console.log(`[doctor] platform=${process.platform} arch=${process.arch} node=${process.version}`);
report(Number(process.versions.node.split('.')[0]) >= 22, 'Node 22+', process.version, 'install Node 22 LTS or newer');
report(isWin, 'Windows', process.platform, 'recording needs Windows (mock mode runs anywhere)');

let electronPath = null;
try {
  electronPath = createRequire(import.meta.url)('electron');
} catch {
  /* reported below */
}
report(
  Boolean(electronPath && existsSync(electronPath)),
  'Electron binary',
  electronPath ?? 'not found',
  'reinstall so the Electron binary downloads (run the install from PowerShell or cmd, not WSL)',
);

const built = ['dist/src/gui/main.js', 'dist/src/gui/preload.js', 'dist/renderer/index.html'];
const missing = built.filter((rel) => !existsSync(join(root, rel)));
report(missing.length === 0, 'Built app', missing.length ? `missing ${missing.join(', ')}` : 'ok', 'run `npm run build`');

if (!existsSync(join(root, 'dist/src/app-paths.js'))) {
  console.log('[doctor] FAILED: build the app first to see file locations');
  process.exit(1);
}
const paths = await import(pathToFileURL(join(root, 'dist/src/app-paths.js')).href);
info(
  'Profile',
  paths.APP.dev
    ? `dev build: its files are kept apart from an installed copy (${paths.PROFILE_ENV}=installed to check that one instead)`
    : 'installed app',
);

const obsExe = paths.obsExeIn(paths.obsDir());
if (existsSync(obsExe)) report(true, 'OBS', obsExe);
else info('OBS', `not installed yet; the app installs it into ${paths.obsDir()} the first time it starts watching`);

if (isWin) {
  const elevated = await import(pathToFileURL(join(root, 'dist/src/obs/elevated.js')).href);
  const task = await elevated.readElevatedTask();
  if (!task) info('Game capture', 'off (turn it on in Settings so OBS can capture the game)');
  else if (!existsSync(task.exe)) report(false, 'Game capture', `task set up but ${task.exe} is missing`, 'turn game capture off and on again in Settings');
  else {
    // The task's own folder: one set up before game capture moved still runs from the old one.
    const { obsDir, version } = elevated.taskInstall(task);
    info('Game capture', `on: OBS ${version ?? '(version unknown)'} runs as admin from ${obsDir}`);
    const { OBS_VERSION } = await import(pathToFileURL(join(root, 'dist/src/obs/install.js')).href);
    if (elevated.isTaskOutdated(task, OBS_VERSION)) {
      const why = version === OBS_VERSION ? `it is in the old folder, not ${elevated.elevatedObsDir()}` : `this app uses OBS ${OBS_VERSION}`;
      info('Game capture', `out of date (${why}): it still works; click Update OBS in Settings > Game capture to move it`);
    }
  }
}

const settingsFile = join(paths.userDataDir(), 'settings.json');
let settings = {};
try {
  settings = JSON.parse(readFileSync(settingsFile, 'utf8'));
  info('Settings', settingsFile);
} catch {
  info('Settings', `${settingsFile} (not created yet: defaults apply)`);
}

const rawOut = typeof settings.outDir === 'string' ? settings.outDir : join(homedir(), 'Videos', paths.APP.displayName);
const outDir = isAbsolute(rawOut) ? rawOut : resolve(root, rawOut);
info('Recordings', outDir);
info('Limits', `delete after ${settings.maxAgeHours ?? 48} h, at most ${settings.maxStorageGb ?? 50} GB`);
let probe = outDir;
while (!existsSync(probe) && dirname(probe) !== probe) probe = dirname(probe);
try {
  const s = statfsSync(probe);
  const free = (s.bavail * s.bsize) / 1024 ** 3;
  report(free >= 10, 'Free space on the recordings drive', `${free.toFixed(1)} GB`, 'free up space: a match takes a few GB');
} catch {
  info('Free space', 'could not be read');
}

info('Logs', paths.logsDir());

if (isWin && paths.APP.dev) {
  info('Launch at login', 'not used by dev builds');
} else if (isWin) {
  try {
    const out = execFileSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', '/v', 'League Recorder'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    info('Launch at login', out.trim().split('\n').pop().trim());
  } catch {
    info('Launch at login', 'off');
  }
}

if (!ok) {
  console.log('[doctor] FAILED: fix the items above, then run `league-recorder` again');
  process.exit(1);
}
console.log('[doctor] OK');
