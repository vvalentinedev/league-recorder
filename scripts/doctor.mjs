// Self-check for the Electron GUI setup. Run: npm run gui:doctor
// Fails with actionable guidance when the per-OS Electron binary or build output is missing.
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const isWin = process.platform === 'win32';
let ok = true;

function check(label, rel, hint) {
  const found = existsSync(join(root, rel));
  console.log(`${found ? 'PASS' : 'FAIL'}  ${label} (${rel})`);
  if (!found) {
    ok = false;
    console.log(`      -> ${hint}`);
  }
}

console.log(`[doctor] platform=${process.platform} node=${process.version}`);
if (Number(process.versions.node.split('.')[0]) < 18) {
  ok = false;
  console.log('FAIL  Node 18+ required -> install Node 18 LTS or newer');
}

check(
  'Electron launcher shim',
  isWin ? 'node_modules/.bin/electron.cmd' : 'node_modules/.bin/electron',
  isWin
    ? 'run `npm install` in PowerShell (not WSL) so npm generates the Windows shim'
    : 'run `npm install` to restore node_modules',
);
check(
  'Electron binary',
  isWin ? 'node_modules/electron/dist/electron.exe' : 'node_modules/electron/dist/electron',
  isWin
    ? 'run `npm install` in PowerShell so the win32 Electron binary is downloaded (a WSL/Linux install cannot run on Windows)'
    : 'run `npm install` to download the Electron binary for this OS',
);
check('Compiled main', 'dist/src/gui/main.js', 'run `npm run build` first');
check('Compiled preload', 'dist/src/gui/preload.js', 'run `npm run build` first');
check('Renderer HTML', 'dist/src/gui/renderer/index.html', 'run `npm run build` first');

if (!ok) {
  console.log('[doctor] FAILED — fix the items above, then retry `npm run gui:dev`');
  process.exit(1);
}
console.log('[doctor] OK — try `npm run gui:dev`');
