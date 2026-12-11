// `prepare`: builds the app. npm runs it after `npm install` in a checkout,
// and in a temporary clone when someone runs `npm install -g github:...`.
//
// In that second case npm passes the -g settings on to the install it runs in
// the clone, so the dev dependencies (TypeScript, Vite) get installed globally,
// or not at all, instead of into the clone, and the build fails. If the build
// tools are missing, install them into this folder first, without those settings.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(root, 'package.json'));
const npmCli = process.env.npm_execpath; // set by npm for scripts

function resolvable(mod) {
  try {
    require.resolve(`${mod}/package.json`);
    return true;
  } catch {
    return false;
  }
}

function npm(args, env = process.env) {
  if (!npmCli) throw new Error('run this through npm (npm run build / npm install)');
  // Run npm's own CLI with this Node: no shell, so no quoting surprises on Windows.
  execFileSync(process.execPath, [npmCli, ...args], { cwd: root, stdio: 'inherit', env });
}

if (!resolvable('typescript') || !resolvable('vite')) {
  console.log('[prepare] build tools missing (installing from git with -g?): installing them into the package folder');
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^npm_config_(global|prefix|location)$/i.test(k)),
  );
  npm(['install', '--no-save', '--include=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--location=project'], env);
}

npm(['run', 'build']);
