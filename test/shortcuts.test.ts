import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SHORTCUTS,
  SHORTCUTS,
  SHORTCUT_ACTIONS,
  actionsFor,
  comboFromEvent,
  comboKeys,
  comboLabel,
  isAppAction,
  isCombo,
  sanitizeShortcuts,
} from '../src/shortcuts.js';

const key = (code: string, mods: Partial<{ ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }> = {}) => ({
  code,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ...mods,
});

describe('shortcuts', () => {
  it('describes and binds every action, with no key used twice by default', () => {
    expect(SHORTCUTS.map((s) => s.action).sort()).toEqual([...SHORTCUT_ACTIONS].sort());
    for (const a of SHORTCUT_ACTIONS) {
      expect(isCombo(DEFAULT_SHORTCUTS[a])).toBe(true);
      expect(actionsFor(DEFAULT_SHORTCUTS, DEFAULT_SHORTCUTS[a])).toEqual([a]);
    }
  });

  it('writes a key press as modifiers in a fixed order plus the physical key', () => {
    expect(comboFromEvent(key('KeyC'))).toBe('KeyC');
    expect(comboFromEvent(key('ArrowLeft', { shiftKey: true, ctrlKey: true }))).toBe('Ctrl+Shift+ArrowLeft');
    expect(comboFromEvent(key('Equal', { altKey: true }))).toBe('Alt+Equal');
  });

  it('ignores lone modifiers and the Windows key', () => {
    expect(comboFromEvent(key('ShiftLeft', { shiftKey: true }))).toBeNull();
    expect(comboFromEvent(key('ControlRight', { ctrlKey: true }))).toBeNull();
    expect(comboFromEvent(key('KeyC', { metaKey: true }))).toBeNull();
    expect(comboFromEvent(key(''))).toBeNull();
  });

  it('labels keys the way they read on the keyboard', () => {
    expect(comboKeys('Ctrl+ArrowLeft')).toEqual(['Ctrl', '←']);
    expect(comboLabel('Shift+Digit0')).toBe('Shift + 0');
    expect(comboLabel('KeyI')).toBe('I');
    expect(comboLabel('Equal')).toBe('=');
    expect(comboLabel('Escape')).toBe('Esc');
    expect(comboLabel('')).toBe('Not set');
  });

  it('keeps valid saved shortcuts and restores defaults for the rest', () => {
    const s = sanitizeShortcuts({ playPause: 'KeyK', zoomIn: 'Ctrl+Ctrl+X', clipStart: '', bogus: 'KeyQ', seekBack: 42 });
    expect(s.playPause).toBe('KeyK');
    expect(s.clipStart).toBe(''); // unbound on purpose
    expect(s.zoomIn).toBe(DEFAULT_SHORTCUTS.zoomIn);
    expect(s.seekBack).toBe(DEFAULT_SHORTCUTS.seekBack);
    expect(s).not.toHaveProperty('bogus');
    expect(sanitizeShortcuts(null)).toEqual(DEFAULT_SHORTCUTS);
  });

  it('rejects combos that are only modifiers or malformed', () => {
    for (const bad of ['Ctrl+', 'Shift+ShiftLeft', 'Alt+Ctrl+KeyA', 'Key C', '../x', 7]) expect(isCombo(bad)).toBe(false);
  });

  it('finds every action sharing a combo', () => {
    const map = { ...DEFAULT_SHORTCUTS, zoomFit: 'KeyC' };
    expect(actionsFor(map, 'KeyC').sort()).toEqual(['clipStart', 'zoomFit']);
    expect(actionsFor(map, '')).toEqual([]);
  });

  it('binds full screen to F and section switching to Alt + arrows, outside the player', () => {
    expect(DEFAULT_SHORTCUTS.fullscreen).toBe('KeyF');
    expect(DEFAULT_SHORTCUTS.prevSection).toBe('Alt+ArrowLeft');
    expect(DEFAULT_SHORTCUTS.nextSection).toBe('Alt+ArrowRight');
    expect(SHORTCUT_ACTIONS.filter(isAppAction).sort()).toEqual(['nextSection', 'prevSection']);
  });

  it('gives settings saved before a shortcut existed its default', () => {
    const { fullscreen: _f, prevSection: _p, nextSection: _n, ...old } = DEFAULT_SHORTCUTS;
    expect(sanitizeShortcuts({ ...old, playPause: 'KeyK' })).toEqual({ ...DEFAULT_SHORTCUTS, playPause: 'KeyK' });
  });
});
