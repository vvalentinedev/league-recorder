import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultGuiSettings, loadGuiSettings } from '../../src/gui/settings.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'lr-settings-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('loadGuiSettings', () => {
  const defaults = defaultGuiSettings({ outDir: 'C:/Users/x/Videos/League Recorder' });

  it('uses the given defaults on first run', async () => {
    expect(await loadGuiSettings(join(dir, 'missing.json'), defaults)).toEqual(defaults);
  });

  it('treats a file from before the welcome wizard as set up', async () => {
    const file = join(dir, 'settings.json');
    await writeFile(file, JSON.stringify({ outDir: 'D:/rec' }));
    expect((await loadGuiSettings(file, defaults)).setupDone).toBe(true);
    await writeFile(file, JSON.stringify({ outDir: 'D:/rec', setupDone: false }));
    expect((await loadGuiSettings(file, defaults)).setupDone).toBe(false);
  });

  it('reads a file saved with a byte-order mark', async () => {
    const file = join(dir, 'settings.json');
    await writeFile(file, '\uFEFF' + JSON.stringify({ outDir: 'D:/rec', maxStorageGb: 20 }));
    const s = await loadGuiSettings(file, defaults);
    expect(s).toMatchObject({ outDir: 'D:/rec', maxStorageGb: 20, maxAgeHours: 48 });
  });

  it('fills in fields an older file lacks, and drops the old retention setting', async () => {
    const file = join(dir, 'settings.json');
    await writeFile(file, JSON.stringify({ outDir: './recordings', retentionDays: 7, maxAgeHours: 0.2 }));
    const s = await loadGuiSettings(file, defaults);
    expect(s).toMatchObject({ outDir: './recordings', maxAgeHours: 1, maxStorageGb: 50 });
    expect(s).not.toHaveProperty('retentionDays');
  });
});
