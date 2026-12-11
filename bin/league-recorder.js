#!/usr/bin/env node
// The `league-recorder` command (npm install -g).
//   league-recorder               open the app (or bring it to the front if it's running)
//   league-recorder --background  start in the tray without opening the window
//   league-recorder --foreground  stay attached to this terminal and print logs
//   league-recorder --doctor      check the install and show where files are kept
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);

if (args.includes('--help') || args.includes('-h')) {
  console.log(`league-recorder: records your League of Legends matches automatically.

  league-recorder               open the app (it keeps running in the tray)
  league-recorder --background  start in the tray only
  league-recorder --foreground  stay in this terminal and print logs
  league-recorder --doctor      check the install and show where files are kept`);
  process.exit(0);
}

if (args.includes('--doctor')) {
  await import('../scripts/doctor.mjs');
} else {
  let electron;
  try {
    // The electron package exports the path to its binary.
    electron = createRequire(import.meta.url)('electron');
  } catch (err) {
    console.error(`Electron is missing or failed to download: ${err.message}\nReinstall: npm install -g league-recorder`);
    process.exit(1);
  }
  const foreground = args.includes('--foreground');
  const appArgs = args.filter((a) => a !== '--foreground');
  const child = spawn(electron, [appDir, ...appArgs], {
    detached: !foreground,
    stdio: foreground ? 'inherit' : 'ignore',
    windowsHide: false,
  });
  if (foreground) {
    child.on('exit', (code) => process.exit(code ?? 0));
  } else {
    child.unref();
    console.log('League Recorder is starting. It keeps running in the system tray; use the tray icon to open or quit it.');
  }
}
