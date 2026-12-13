import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appIdentity, detectDevProfile, PROFILE_ENV } from '../src/app-paths.js';

const dirs: string[] = [];
function packageDir(files: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'lr-profile-'));
  dirs.push(dir);
  for (const f of ['package.json', ...files]) writeFileSync(join(dir, f), '{}');
  return dir;
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('detectDevProfile', () => {
  it('treats a source checkout as a dev build', () => {
    expect(detectDevProfile({}, packageDir(['tsconfig.json']))).toBe(true);
  });

  it('treats Setup.exe and npm installs (no tsconfig.json) as the installed app', () => {
    expect(detectDevProfile({}, packageDir([]))).toBe(false);
    expect(detectDevProfile({}, null)).toBe(false);
  });

  it('follows the environment variable either way', () => {
    expect(detectDevProfile({ [PROFILE_ENV]: 'installed' }, packageDir(['tsconfig.json']))).toBe(false);
    expect(detectDevProfile({ [PROFILE_ENV]: ' Dev ' }, packageDir([]))).toBe(true);
  });

  it('ignores an unknown value', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(detectDevProfile({ [PROFILE_ENV]: 'prod' }, packageDir([]))).toBe(false);
    expect(detectDevProfile({ [PROFILE_ENV]: 'prod' }, packageDir(['tsconfig.json']))).toBe(true);
  });
});

describe('app identity', () => {
  it('keeps the installed names unchanged (existing settings, task and shortcuts depend on them)', () => {
    expect(appIdentity(false)).toEqual({
      dev: false,
      id: 'league-recorder',
      displayName: 'League Recorder',
      elevatedName: 'League Recorder OBS',
    });
  });

  it('shares no name between the dev build and the installed app', () => {
    const dev = appIdentity(true);
    const installed = appIdentity(false);
    expect(dev.id).not.toBe(installed.id);
    expect(dev.displayName).not.toBe(installed.displayName);
    expect(dev.elevatedName).not.toBe(installed.elevatedName);
  });

  it('puts a dev build in its own folders', async () => {
    vi.stubEnv(PROFILE_ENV, 'dev');
    vi.stubEnv('APPDATA', 'C:\\Users\\x\\AppData\\Roaming');
    vi.stubEnv('LOCALAPPDATA', 'C:\\Users\\x\\AppData\\Local');
    vi.resetModules();
    const p = await import('../src/app-paths.js');
    expect(p.APP.dev).toBe(true);
    expect(p.userDataDir()).toBe(join('C:\\Users\\x\\AppData\\Roaming', 'league-recorder-dev'));
    expect(p.obsDir()).toBe(join('C:\\Users\\x\\AppData\\Local', 'league-recorder-dev', 'obs'));
    expect(p.logsDir()).toBe(join('C:\\Users\\x\\AppData\\Local', 'league-recorder-dev', 'logs'));
  });
});
