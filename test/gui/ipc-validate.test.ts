import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { IpcValidationError, isInsideDir, mergeRendererSettings, parseSessionDir } from '../../src/gui/ipc-validate.js';
import { defaultGuiSettings } from '../../src/gui/settings.js';

const current = { ...defaultGuiSettings(), obsExe: 'C:/safe/obs64.exe' };
const valid = {
  lolBaseUrl: 'https://127.0.0.1:2999',
  outDir: 'D:/Videos/League',
  obsPort: 4455,
  obsMonitor: -1,
  inGamePollMs: 1000,
  outOfGamePollMs: 5000,
  stopDelaySec: 5,
  mockObs: false,
  obsVisible: false,
  autoStartWatching: true,
  launchAtLogin: true,
};

describe('mergeRendererSettings', () => {
  it('accepts valid dashboard settings', () => {
    const out = mergeRendererSettings(current, valid);
    expect(out.outDir).toBe('D:/Videos/League');
    expect(out.stopDelaySec).toBe(5);
  });

  it('never takes obsExe (or other CLI-only fields) from the renderer', () => {
    const out = mergeRendererSettings(current, {
      ...valid,
      obsExe: 'C:/Windows/System32/calc.exe',
      obsProfile: 'evil',
    });
    expect(out.obsExe).toBe('C:/safe/obs64.exe');
    expect(out.obsProfile).toBe(current.obsProfile);
  });

  it('accepts the mock server URL on plain http loopback', () => {
    expect(mergeRendererSettings(current, { ...valid, lolBaseUrl: 'http://127.0.0.1:2998' }).lolBaseUrl).toBe(
      'http://127.0.0.1:2998',
    );
  });

  it.each([
    ['remote LoL URL', { lolBaseUrl: 'https://evil.example.com:2999' }],
    ['non-http LoL URL', { lolBaseUrl: 'file:///C:/x' }],
    ['privileged port', { obsPort: 80 }],
    ['fractional poll', { inGamePollMs: 10.5 }],
    ['too-fast poll', { inGamePollMs: 1 }],
    ['negative stop delay', { stopDelaySec: -1 }],
    ['empty outDir', { outDir: '   ' }],
    ['non-boolean flag', { mockObs: 'yes' }],
  ])('rejects %s', (_label, patch) => {
    expect(() => mergeRendererSettings(current, { ...valid, ...patch })).toThrow(IpcValidationError);
  });

  it('rejects non-objects', () => {
    expect(() => mergeRendererSettings(current, null)).toThrow(IpcValidationError);
    expect(() => mergeRendererSettings(current, 'settings')).toThrow(IpcValidationError);
  });
});

describe('session path checks', () => {
  const rec = resolve('/data/recordings');

  it('isInsideDir handles traversal and look-alike siblings', () => {
    expect(isInsideDir(resolve(rec, 'a/b'), rec)).toBe(true);
    expect(isInsideDir(rec, rec)).toBe(true);
    expect(isInsideDir(resolve(rec, '../other'), rec)).toBe(false);
    expect(isInsideDir(resolve('/data/recordings-evil'), rec)).toBe(false);
  });

  it('parseSessionDir accepts a session folder inside recordings', () => {
    expect(parseSessionDir(resolve(rec, '2026-12-07T19-04-12-345Z'), rec)).toBe(resolve(rec, '2026-12-07T19-04-12-345Z'));
  });

  it('parseSessionDir allows a folder whose name merely starts with ".."', () => {
    expect(parseSessionDir(resolve(rec, '..weird'), rec)).toBe(resolve(rec, '..weird'));
  });

  it.each([
    ['the recordings dir itself', rec],
    ['a parent traversal', resolve(rec, '..', 'Windows')],
    ['an unrelated absolute path', resolve('/Windows/System32/calc.exe')],
    ['a non-string', 42],
    ['an empty string', ''],
  ])('parseSessionDir rejects %s', (_label, input) => {
    expect(() => parseSessionDir(input, rec)).toThrow(IpcValidationError);
  });
});
