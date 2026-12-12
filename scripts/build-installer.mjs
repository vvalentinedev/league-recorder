// `npm run dist`: builds release/LeagueRecorderSetup.exe (Windows).
//
// The app is staged in .stage/ first: the npm package lists electron under
// "dependencies" (`npm install -g` must download it), which electron-builder
// refuses. The staged package.json is the same package without electron,
// scripts or dev tooling, with only its runtime dependencies installed.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const stage = join(root, '.stage');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

// Run npm's and electron-builder's own scripts with this node: npm.cmd would need a shell.
const npmCli = process.env.npm_execpath;
if (!npmCli?.endsWith('.js')) {
  console.error('Run this with npm: npm run dist');
  process.exit(1);
}
const npm = (args, cwd) => execFileSync(process.execPath, [npmCli, ...args], { cwd, stdio: 'inherit' });

if (process.platform !== 'win32') {
  console.error('The installer is built on Windows (NSIS and the Windows Electron binary).');
  process.exit(1);
}

console.log('[dist] building the app');
npm(['run', 'build'], root);

console.log(`[dist] staging in ${stage}`);
rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
for (const dir of ['dist/src', 'dist/renderer', 'assets']) {
  if (!existsSync(join(root, dir))) throw new Error(`${dir} is missing: did the build fail?`);
  cpSync(join(root, dir), join(stage, dir), { recursive: true });
}
const { electron, ...dependencies } = pkg.dependencies;
if (!electron) throw new Error('package.json: electron is not a dependency any more, update this script');
writeFileSync(
  join(stage, 'package.json'),
  JSON.stringify(
    {
      name: pkg.name,
      version: pkg.version,
      description: pkg.description,
      author: pkg.author ?? 'League Recorder contributors',
      license: pkg.license,
      type: pkg.type,
      main: pkg.main,
      dependencies,
    },
    null,
    2,
  ),
);
// The lockfile keeps the staged dependencies at the versions the checkout tested.
cpSync(join(root, 'package-lock.json'), join(stage, 'package-lock.json'));
npm(['install', '--omit=dev', '--no-audit', '--no-fund', '--ignore-scripts'], stage);

console.log('[dist] packaging with electron-builder');
const electronVersion = JSON.parse(readFileSync(join(root, 'node_modules', 'electron', 'package.json'), 'utf8')).version;
execFileSync(
  process.execPath,
  [
    join(root, 'node_modules', 'electron-builder', 'cli.js'),
    '--win',
    '--config',
    'electron-builder.yml',
    `--config.electronVersion=${electronVersion}`,
    '--publish',
    'never',
  ],
  { cwd: root, stdio: 'inherit' },
);
console.log(`[dist] done: ${join(root, 'release', 'LeagueRecorderSetup.exe')}`);
