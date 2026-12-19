// Keyboard shortcuts for the player: what they do, their default keys, and how
// a key press is written down. Shared by the settings file (main process) and
// the renderer, so it has no imports.
//
// A combo is "Ctrl+Alt+Shift+<code>" (modifiers in that order, each optional),
// where <code> is KeyboardEvent.code: the physical key, so shortcuts don't move
// when the keyboard layout or Shift changes the character. '' means unbound.

export const SHORTCUT_ACTIONS = [
  'playPause',
  'seekBackFine',
  'seekForwardFine',
  'seekBack',
  'seekForward',
  'seekBackLarge',
  'seekForwardLarge',
  'prevMarker',
  'nextMarker',
  'theaterMode',
  'fullscreen',
  'zoomIn',
  'zoomOut',
  'zoomFit',
  'clipStart',
  'clipSetStart',
  'clipSetEnd',
  'clipCreate',
  'clipCancel',
  'prevSection',
  'nextSection',
] as const;

export type ShortcutAction = (typeof SHORTCUT_ACTIONS)[number];
export type ShortcutMap = Record<ShortcutAction, string>;

/** Shortcuts that work anywhere in the app, not only in the player. */
export const APP_ACTIONS = ['prevSection', 'nextSection'] as const satisfies readonly ShortcutAction[];
export type AppAction = (typeof APP_ACTIONS)[number];
export type PlayerAction = Exclude<ShortcutAction, AppAction>;

export function isAppAction(a: ShortcutAction): a is AppAction {
  return (APP_ACTIONS as readonly ShortcutAction[]).includes(a);
}

/** Seconds moved by the seek shortcuts. */
export const SEEK_STEP_SEC = { fine: 1, normal: 5, large: 30 } as const;

export interface ShortcutInfo {
  action: ShortcutAction;
  label: string;
  group: 'Playback' | 'Timeline' | 'Clips' | 'App';
}

export const SHORTCUTS: readonly ShortcutInfo[] = [
  { action: 'playPause', label: 'Play / pause', group: 'Playback' },
  { action: 'seekBackFine', label: `Back ${SEEK_STEP_SEC.fine} second`, group: 'Playback' },
  { action: 'seekForwardFine', label: `Forward ${SEEK_STEP_SEC.fine} second`, group: 'Playback' },
  { action: 'seekBack', label: `Back ${SEEK_STEP_SEC.normal} seconds`, group: 'Playback' },
  { action: 'seekForward', label: `Forward ${SEEK_STEP_SEC.normal} seconds`, group: 'Playback' },
  { action: 'seekBackLarge', label: `Back ${SEEK_STEP_SEC.large} seconds`, group: 'Playback' },
  { action: 'seekForwardLarge', label: `Forward ${SEEK_STEP_SEC.large} seconds`, group: 'Playback' },
  { action: 'prevMarker', label: 'Previous marker', group: 'Playback' },
  { action: 'nextMarker', label: 'Next marker', group: 'Playback' },
  { action: 'theaterMode', label: 'Theater mode (hide the list)', group: 'Playback' },
  { action: 'fullscreen', label: 'Full screen', group: 'Playback' },
  { action: 'zoomIn', label: 'Zoom in', group: 'Timeline' },
  { action: 'zoomOut', label: 'Zoom out', group: 'Timeline' },
  { action: 'zoomFit', label: 'Show the whole video', group: 'Timeline' },
  { action: 'clipStart', label: 'Start a clip', group: 'Clips' },
  { action: 'clipSetStart', label: 'Set clip start at the playhead', group: 'Clips' },
  { action: 'clipSetEnd', label: 'Set clip end at the playhead', group: 'Clips' },
  { action: 'clipCreate', label: 'Create the clip', group: 'Clips' },
  { action: 'clipCancel', label: 'Cancel the clip', group: 'Clips' },
  { action: 'prevSection', label: 'Previous section (Recordings, Clips, …)', group: 'App' },
  { action: 'nextSection', label: 'Next section', group: 'App' },
];

export const DEFAULT_SHORTCUTS: ShortcutMap = {
  playPause: 'Space',
  seekBackFine: 'Shift+ArrowLeft',
  seekForwardFine: 'Shift+ArrowRight',
  seekBack: 'ArrowLeft',
  seekForward: 'ArrowRight',
  seekBackLarge: 'Ctrl+ArrowLeft',
  seekForwardLarge: 'Ctrl+ArrowRight',
  prevMarker: 'Comma',
  nextMarker: 'Period',
  theaterMode: 'KeyT',
  fullscreen: 'KeyF',
  zoomIn: 'Equal',
  zoomOut: 'Minus',
  zoomFit: 'Digit0',
  clipStart: 'KeyC',
  clipSetStart: 'KeyI',
  clipSetEnd: 'KeyO',
  clipCreate: 'Enter',
  clipCancel: 'Escape',
  prevSection: 'Alt+ArrowLeft',
  nextSection: 'Alt+ArrowRight',
};

const COMBO = /^(Ctrl\+)?(Alt\+)?(Shift\+)?[A-Za-z][A-Za-z0-9]{0,30}$/;
const MODIFIER_CODES = /^(Control|Shift|Alt|Meta|OS)(Left|Right)?$/;

export function isCombo(v: unknown): v is string {
  return typeof v === 'string' && (v === '' || (COMBO.test(v) && !MODIFIER_CODES.test(v.split('+').pop()!)));
}

/** Every action gets a valid combo: the saved one, else the default. Unknown keys are dropped. */
export function sanitizeShortcuts(raw: unknown): ShortcutMap {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const out = { ...DEFAULT_SHORTCUTS };
  for (const a of SHORTCUT_ACTIONS) if (isCombo(src[a])) out[a] = src[a];
  return out;
}

export interface KeyLike {
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

/** The combo a key press makes; null for a lone modifier or anything with the Windows key. */
export function comboFromEvent(e: KeyLike): string | null {
  if (e.metaKey || !e.code || MODIFIER_CODES.test(e.code)) return null;
  const combo = `${e.ctrlKey ? 'Ctrl+' : ''}${e.altKey ? 'Alt+' : ''}${e.shiftKey ? 'Shift+' : ''}${e.code}`;
  return COMBO.test(combo) ? combo : null;
}

const KEY_LABELS: Record<string, string> = {
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Equal: '=',
  Minus: '-',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  BracketLeft: '[',
  BracketRight: ']',
  NumpadAdd: 'Num +',
  NumpadSubtract: 'Num -',
  NumpadMultiply: 'Num *',
  NumpadDivide: 'Num /',
  NumpadDecimal: 'Num .',
  NumpadEnter: 'Num Enter',
  Escape: 'Esc',
};

function keyLabel(code: string): string {
  if (KEY_LABELS[code]) return KEY_LABELS[code];
  const m = /^(?:Key|Digit)([A-Z0-9])$/.exec(code) ?? /^Numpad([0-9])$/.exec(code);
  if (m) return code.startsWith('Numpad') ? `Num ${m[1]}` : m[1]!;
  return code;
}

/** "Ctrl+ArrowLeft" → ["Ctrl", "←"]; [] when unbound. */
export function comboKeys(combo: string): string[] {
  if (!combo) return [];
  const parts = combo.split('+');
  const code = parts.pop()!;
  return [...parts, keyLabel(code)];
}

export function comboLabel(combo: string): string {
  return combo ? comboKeys(combo).join(' + ') : 'Not set';
}

/** The actions bound to `combo`, for spotting a key used twice. */
export function actionsFor(map: ShortcutMap, combo: string): ShortcutAction[] {
  if (!combo) return [];
  return SHORTCUT_ACTIONS.filter((a) => map[a] === combo);
}
