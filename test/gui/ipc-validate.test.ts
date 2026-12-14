import { describe, expect, it } from 'vitest';
import { CreateClipSchema, IpcValidationError, TitleSchema, mergeRendererSettings, parseArg } from '../../src/gui/ipc-validate.js';
import { DEFAULT_SHORTCUTS } from '../../src/shortcuts.js';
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

describe('clips folder and shortcuts', () => {
  it('keeps the current ones when the dashboard does not send them', () => {
    const out = mergeRendererSettings({ ...current, clipsDir: 'D:/Clips' }, valid);
    expect(out.clipsDir).toBe('D:/Clips');
    expect(out.shortcuts).toEqual(current.shortcuts);
  });

  it('takes a new clips folder and a full set of valid shortcuts', () => {
    const shortcuts = { ...DEFAULT_SHORTCUTS, playPause: 'KeyK', clipStart: '' };
    const out = mergeRendererSettings(current, { ...valid, clipsDir: 'E:/Clips', shortcuts });
    expect(out).toMatchObject({ clipsDir: 'E:/Clips', shortcuts });
  });

  it.each([
    ['an unknown action', { ...DEFAULT_SHORTCUTS, launchMissiles: 'KeyL' }],
    ['a missing action', { playPause: 'Space' }],
    ['a malformed combo', { ...DEFAULT_SHORTCUTS, playPause: 'Ctrl+' }],
  ])('rejects shortcuts with %s', (_label, shortcuts) => {
    expect(() => mergeRendererSettings(current, { ...valid, shortcuts })).toThrow(IpcValidationError);
  });
});

describe('TitleSchema', () => {
  it('makes one trimmed line of at most 100 characters', () => {
    expect(TitleSchema.parse('  a\nb\u0007c ')).toBe('a b c');
    expect(TitleSchema.parse('x'.repeat(150))).toHaveLength(100);
    expect(TitleSchema.parse('   ')).toBe('');
    expect(() => TitleSchema.parse(5)).toThrow();
  });
});

describe('CreateClipSchema', () => {
  const req = { sessionId: 's', startSec: 600, endSec: 630, title: 'Baron' };
  it('accepts a clip request', () => {
    expect(CreateClipSchema.parse(req)).toEqual(req);
  });
  it.each([
    ['too short', { endSec: 600.5 }],
    ['backwards', { endSec: 500 }],
    ['negative', { startSec: -5 }],
    ['over three hours', { endSec: 600 + 3 * 3600 + 1 }],
    ['not a number', { startSec: 'x' }],
    ['infinite', { endSec: Infinity }],
  ])('rejects one %s', (_label, patch) => {
    expect(() => CreateClipSchema.parse({ ...req, ...patch })).toThrow();
  });
});

describe('parseArg', () => {
  it('throws a readable IpcValidationError', () => {
    const req = { sessionId: 's', startSec: 10, endSec: 10.2, title: '' };
    expect(() => parseArg(CreateClipSchema, req)).toThrow(new IpcValidationError('a clip must be at least 1 second long'));
    expect(parseArg(TitleSchema, ' ok ')).toBe('ok');
  });
});
