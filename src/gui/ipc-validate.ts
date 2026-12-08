// Validation for everything the renderer sends to the main process.
// The renderer is treated as untrusted: a compromised page must not be able to
// choose which executable we spawn, point the poller at a remote host, or open
// arbitrary paths through the shell.
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import type { GuiSettings } from './settings.js';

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
});

export class IpcValidationError extends Error {}

/** Merge renderer-submitted settings into the current ones, or throw IpcValidationError. */
export function mergeRendererSettings(current: GuiSettings, input: unknown): GuiSettings {
  const parsed = RendererSettingsSchema.safeParse(input);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join('.') || 'settings'}: ${i.message}`).join('; ');
    throw new IpcValidationError(`Invalid settings — ${details}`);
  }
  return { ...current, ...parsed.data };
}

// Path of `target` relative to `dir`, or null if it escapes `dir`.
// Case-insensitive on Windows; `..` segments are resolved first.
function relativeInside(target: string, dir: string): string | null {
  const norm = (p: string) => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p));
  const rel = relative(norm(dir), norm(target));
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  return rel;
}

/** True when `target` is `dir` itself or somewhere beneath it. */
export function isInsideDir(target: string, dir: string): boolean {
  return relativeInside(target, dir) !== null;
}

/** Validate a session directory sent by the renderer: strictly inside the recordings dir. */
export function parseSessionDir(input: unknown, recordingsDir: string): string {
  const dir = z.string().min(1).max(2048).safeParse(input);
  if (!dir.success) throw new IpcValidationError('Invalid session path');
  const abs = resolve(recordingsDir, dir.data);
  const rel = relativeInside(abs, recordingsDir);
  if (!rel) throw new IpcValidationError('Session path is outside the recordings folder');
  return abs;
}
