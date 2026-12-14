// Validation for everything the renderer sends to the main process.
// The renderer is treated as untrusted: a compromised page must not be able to
// choose which executable we spawn, point the poller at a remote host, or open
// arbitrary paths through the shell (session ids: src/core/media/library.ts).
import { z } from 'zod';
import { cleanTitle } from '../core/media/library.js';
import { SHORTCUT_ACTIONS, isCombo, type ShortcutAction } from '../shortcuts.js';
import { MAX_AGE_HOURS, MAX_STORAGE_GB, type GuiSettings } from './settings.js';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

const loopbackUrl = z
  .string()
  .trim()
  .max(200)
  .refine((v) => {
    try {
      const u = new URL(v);
      return (u.protocol === 'https:' || u.protocol === 'http:') && LOOPBACK_HOSTS.has(u.hostname);
    } catch {
      return false;
    }
  }, 'must be an http(s) URL on 127.0.0.1 / localhost');

const int = (min: number, max: number) => z.coerce.number().int().min(min).max(max);

const combo = z.string().max(64).refine(isCombo, 'not a valid shortcut');
const ShortcutsSchema = z
  .object(Object.fromEntries(SHORTCUT_ACTIONS.map((a) => [a, combo])) as Record<ShortcutAction, typeof combo>)
  .strict();

/** A name the user typed for a recording or clip: one line, no control characters. */
export const TitleSchema = z
  .string()
  .max(200)
  .transform((v) => cleanTitle(v) ?? '');

/** Session ids to act on at once; each is checked by the library. */
export const SessionIdsSchema = z.array(z.string().max(100)).min(1).max(1000);

/** A clip request from the renderer; the session id is checked by the library. */
export const CreateClipSchema = z
  .object({
    sessionId: z.string().max(100),
    startSec: z.number().finite().min(0),
    endSec: z.number().finite().min(0),
    title: TitleSchema,
  })
  .refine((r) => r.endSec - r.startSec >= 1, 'a clip must be at least 1 second long')
  .refine((r) => r.endSec - r.startSec <= 3 * 3600, 'a clip can be at most 3 hours long');

/**
 * The settings fields the dashboard may change. Anything not listed here
 * (obsExe, obsCollection, obsProfile, obsScene) is CLI/debug-only and is kept
 * from the current settings — never taken from the renderer.
 */
export const RendererSettingsSchema = z.object({
  lolBaseUrl: loopbackUrl,
  outDir: z.string().trim().min(1).max(1024),
  obsPort: int(1024, 65535),
  obsMonitor: int(-1, 32),
  inGamePollMs: int(200, 60_000),
  outOfGamePollMs: int(500, 120_000),
  stopDelaySec: int(0, 300),
  mockObs: z.boolean(),
  obsVisible: z.boolean(),
  autoStartWatching: z.boolean(),
  launchAtLogin: z.boolean(),
  maxAgeHours: int(1, MAX_AGE_HOURS),
  maxStorageGb: int(1, MAX_STORAGE_GB),
  // Optional so an older dashboard build (or a test) that doesn't send them keeps the current ones.
  clipsDir: z.string().trim().min(1).max(1024).optional(),
  shortcuts: ShortcutsSchema.optional(),
});

export class IpcValidationError extends Error {}

/** Merge renderer-submitted settings into the current ones, or throw IpcValidationError. */
export function mergeRendererSettings(current: GuiSettings, input: unknown): GuiSettings {
  const parsed = RendererSettingsSchema.safeParse(input);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join('.') || 'settings'}: ${i.message}`).join('; ');
    throw new IpcValidationError(`Invalid settings — ${details}`);
  }
  const { clipsDir, shortcuts, ...rest } = parsed.data;
  return { ...current, ...rest, clipsDir: clipsDir ?? current.clipsDir, shortcuts: shortcuts ?? current.shortcuts };
}

/** Parse a renderer argument, failing with a readable message (a ZodError's message is JSON). */
export function parseArg<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  throw new IpcValidationError(parsed.error.issues.map((i) => i.message).join('; '));
}
