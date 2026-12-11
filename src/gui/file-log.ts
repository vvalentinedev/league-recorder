// Mirrors the main process console to a log file, so a tray app started at
// login (no terminal) still leaves something to attach to a bug report.
import { createWriteStream, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { format } from 'node:util';

const MAX_BYTES = 5 * 1024 * 1024;

/** Start logging to `<dir>/main.log` (the previous run's log rolls to main.1.log past 5 MB). */
export function startFileLog(dir: string): string {
  const file = join(dir, 'main.log');
  try {
    mkdirSync(dir, { recursive: true });
    if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) > MAX_BYTES) renameSync(file, join(dir, 'main.1.log'));
  } catch {
    /* logging must never stop the app */
  }
  const out = createWriteStream(file, { flags: 'a' });
  out.on('error', () => undefined);
  const write = (level: string, args: unknown[]) => out.write(`${new Date().toISOString()} ${level} ${format(...args)}\n`);

  for (const level of ['log', 'info', 'warn', 'error'] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      write(level.toUpperCase().padEnd(5), args);
      try {
        original(...args);
      } catch {
        /* no console attached (started detached) */
      }
    };
  }
  // The monitor variant only observes: Electron's own crash handling stays as it is.
  process.on('uncaughtExceptionMonitor', (err) => write('FATAL', [err]));
  process.on('unhandledRejection', (err) => write('ERROR', ['unhandled rejection:', err]));
  write('INFO ', [`--- league-recorder starting (pid ${process.pid}) ---`]);
  return file;
}
