import { describe, expect, it } from 'vitest';
import { IpcValidationError, mergeRendererSettings } from '../../src/gui/ipc-validate.js';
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
  maxAgeHours: 48,
  maxStorageGb: 50,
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
    ['zero age limit', { maxAgeHours: 0 }],
    ['fractional size limit', { maxStorageGb: 1.5 }],
    ['missing size limit', { maxStorageGb: undefined }],
  ])('rejects %s', (_label, patch) => {
    expect(() => mergeRendererSettings(current, { ...valid, ...patch })).toThrow(IpcValidationError);
  });

  it('rejects non-objects', () => {
    expect(() => mergeRendererSettings(current, null)).toThrow(IpcValidationError);
    expect(() => mergeRendererSettings(current, 'settings')).toThrow(IpcValidationError);
  });
});
