import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { obsExeIn } from '../../src/app-paths.js';
import { ObsInstallError, installObs, type InstallProgress, type ObsAsset } from '../../src/obs/install.js';

const TAR = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
const canZip = process.platform === 'win32' && existsSync(TAR);

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'lr-obs-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** A fake portable OBS folder. */
async function fakeObs(dir: string): Promise<void> {
  await mkdir(join(dir, 'bin', '64bit'), { recursive: true });
  await mkdir(join(dir, 'data'), { recursive: true });
  await writeFile(obsExeIn(dir), 'not really obs');
  await writeFile(join(dir, 'data', 'locale.ini'), 'x');
}

/** Zip `dir`'s contents (optionally under one top folder) and serve it like the release would. */
async function zipAsset(nested = false): Promise<{ asset: ObsAsset; fetchImpl: typeof fetch; calls: () => number }> {
  const src = join(root, 'src');
  await fakeObs(nested ? join(src, 'OBS-Studio') : src);
  const zip = join(root, 'obs.zip');
  execFileSync(TAR, ['-a', '-cf', zip, '-C', src, '.']);
  const bytes = await readFile(zip);
  const asset = { url: 'https://example.test/obs.zip', size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  const fetchImpl = vi.fn(() => Promise.resolve(new Response(bytes)));
  return { asset, fetchImpl: fetchImpl as unknown as typeof fetch, calls: () => fetchImpl.mock.calls.length };
}

describe.runIf(canZip)('installObs (download)', () => {
  it('downloads, verifies and unpacks OBS, leaving nothing else behind', async () => {
    const { asset, fetchImpl } = await zipAsset();
    const dest = join(root, 'data', 'obs');
    const phases: InstallProgress['phase'][] = [];
    await installObs(dest, { asset, fetchImpl, onProgress: (p) => phases.push(p.phase) });

    expect(existsSync(obsExeIn(dest))).toBe(true);
    expect(await readdir(join(root, 'data'))).toEqual(['obs']);
    expect(phases).toContain('download');
    expect(phases.slice(-2)).toEqual(['extract', 'done']);
  });

  it('accepts a zip with everything inside one top folder', async () => {
    const { asset, fetchImpl } = await zipAsset(true);
    const dest = join(root, 'obs');
    await installObs(dest, { asset, fetchImpl });
    expect(existsSync(obsExeIn(dest))).toBe(true);
  });

  it('rejects a download that does not match the pinned hash, and installs nothing', async () => {
    const { asset, fetchImpl } = await zipAsset();
    const dest = join(root, 'data', 'obs');
    await expect(installObs(dest, { asset: { ...asset, sha256: '0'.repeat(64) }, fetchImpl })).rejects.toThrow(ObsInstallError);
    expect(existsSync(dest)).toBe(false);
    expect(await readdir(join(root, 'data')).catch(() => [])).toEqual([]);
  });

  it('does nothing when OBS is already installed', async () => {
    const { asset, fetchImpl, calls } = await zipAsset();
    const dest = join(root, 'obs');
    await fakeObs(dest);
    await installObs(dest, { asset, fetchImpl });
    expect(calls()).toBe(0);
  });
});

describe('installObs (local copy)', () => {
  it("copies a dev checkout's OBS without its config and logs", async () => {
    const vendor = join(root, 'vendor');
    await fakeObs(vendor);
    await mkdir(join(vendor, 'config', 'obs-studio'), { recursive: true });
    await writeFile(join(vendor, 'obs-managed.log'), 'old log');
    const dest = join(root, 'obs');

    await installObs(dest, { localCopy: vendor });

    expect(existsSync(obsExeIn(dest))).toBe(true);
    expect((await readdir(dest)).sort()).toEqual(['bin', 'data']);
  });
});
