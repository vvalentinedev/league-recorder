// Game capture needs OBS to run as admin; the app itself does not. A one-time
// setup (one UAC prompt) copies OBS into Program Files and registers a
// scheduled task that runs it with highest privileges. After that the app
// starts and ends the task without prompts (`schtasks /run`, `/end`).
//
// Security: the task runs files only admins can change (Program Files), and
// normal processes can't change the task itself (checked: "Access denied").
// Its WebSocket password is in the task's arguments, readable by any program
// running as this user; that is what lets the app connect.
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { APP, obsExeIn } from '../app-paths.js';

const run = promisify(execFile);

/** A dev build registers its own task, so it never rewrites the installed app's. */
export const TASK_NAME = APP.elevatedName;
/** Windows' "the operation was canceled by the user" (UAC declined). */
export const UAC_CANCELLED = 1223;

export interface ElevatedTask {
  exe: string;
  port: number;
  password: string;
}

export interface TaskArgs {
  port: number;
  password: string;
  collection: string;
  profile: string;
  scene: string;
}

function programFiles(): string {
  return process.env.ProgramW6432 ?? process.env.ProgramFiles ?? 'C:\\Program Files';
}

/**
 * Program Files\League Recorder OBS (a dev build: "... (dev)"): only admins can
 * change it. Not "League Recorder": Setup.exe installs the app there when it's
 * installed for all users, and turning game capture off deletes this folder.
 */
export function elevatedRoot(): string {
  return join(programFiles(), APP.elevatedName);
}

/** Where game capture kept OBS before Setup.exe existed (obs\ and VERSION). */
export function legacyElevatedRoot(): string {
  return join(programFiles(), 'League Recorder');
}

export function elevatedObsDir(): string {
  return join(elevatedRoot(), 'obs');
}

/** The OBS version copied by the last setup, or null if none. */
export function elevatedObsVersion(root = elevatedRoot()): string | null {
  try {
    return readFileSync(join(root, 'VERSION'), 'utf8').trim() || null;
  } catch {
    return null;
  }
}

/** The folder holding obs\ and VERSION, from the task's exe (<root>\obs\bin\64bit\obs64.exe). */
export function elevatedRootOf(exe: string): string {
  return dirname(dirname(dirname(dirname(exe))));
}

/**
 * Where the registered task's OBS really is and which version it is. Not
 * elevatedObsDir(): a task set up before the folder moved still runs from the
 * old one until game capture is turned on again.
 */
export function taskInstall(task: ElevatedTask): { obsDir: string; version: string | null } {
  const root = elevatedRootOf(task.exe);
  return { obsDir: join(root, 'obs'), version: elevatedObsVersion(root) };
}

/**
 * Set up with an OBS other than `version`, or in the old folder: turning it on
 * again updates it.
 */
export function isTaskOutdated(task: ElevatedTask, version: string): boolean {
  const root = elevatedRootOf(task.exe);
  return root.toLowerCase() !== elevatedRoot().toLowerCase() || elevatedObsVersion(root) !== version;
}

/**
 * Removes the OBS copy from the old folder. The folder itself goes only if
 * nothing else is left in it: the app may be installed there now. A dev build
 * leaves it: that cleanup belongs to the installed app.
 */
function removeLegacyCopy(): string {
  if (APP.dev) return '';
  const legacy = legacyElevatedRoot();
  return `
  if (Test-Path ${psQuote(join(legacy, 'obs'))}) { Remove-Item -Recurse -Force ${psQuote(join(legacy, 'obs'))} }
  Remove-Item -Force ${psQuote(join(legacy, 'VERSION'))} -ErrorAction SilentlyContinue
  if ((Test-Path ${psQuote(legacy)}) -and -not (Get-ChildItem -Force ${psQuote(legacy)})) { Remove-Item -Force ${psQuote(legacy)} }`;
}

/** OBS command line for the task (fixed at setup: the task can't take arguments per run). */
export function taskArguments(a: TaskArgs): string {
  const q = (s: string) => `"${s.replaceAll('"', '')}"`;
  return [
    '--portable',
    '--minimize-to-tray',
    '--disable-updater',
    '--disable-shutdown-check',
    '--multi',
    `--collection ${q(a.collection)}`,
    `--profile ${q(a.profile)}`,
    `--scene ${q(a.scene)}`,
    `--websocket_port ${a.port}`,
    `--websocket_password ${a.password}`,
  ].join(' ');
}

const unescapeXml = (s: string) =>
  s
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');

/** Reads exe, port and password back from `schtasks /query /xml` output. */
export function parseTaskXml(xml: string): ElevatedTask | null {
  const command = /<Command>([^<]*)<\/Command>/.exec(xml)?.[1];
  const args = unescapeXml(/<Arguments>([^<]*)<\/Arguments>/.exec(xml)?.[1] ?? '');
  const port = Number(/--websocket_port (\d+)/.exec(args)?.[1]);
  const password = /--websocket_password ([0-9a-f]+)/.exec(args)?.[1];
  if (!command || !password || !Number.isInteger(port) || port <= 0 || port > 65535) return null;
  return { exe: unescapeXml(command).replace(/^"|"$/g, ''), port, password };
}

/** The registered task, or null if game capture isn't set up. */
export async function readElevatedTask(): Promise<ElevatedTask | null> {
  if (process.platform !== 'win32') return null;
  try {
    const { stdout } = await run('schtasks', ['/query', '/tn', TASK_NAME, '/xml'], { windowsHide: true });
    return parseTaskXml(stdout);
  } catch {
    return null; // not registered
  }
}

/** Set up and usable: the task exists and its OBS is still there. */
export async function readUsableTask(): Promise<ElevatedTask | null> {
  const task = await readElevatedTask();
  return task && existsSync(task.exe) ? task : null;
}

export async function runTask(): Promise<void> {
  await run('schtasks', ['/run', '/tn', TASK_NAME], { windowsHide: true });
}

/** Ends the task, which kills OBS at once: stop any recording first. */
export async function endTask(): Promise<void> {
  await run('schtasks', ['/end', '/tn', TASK_NAME], {
    windowsHide: true,
  }).catch(() => undefined);
}

/** A PowerShell single-quoted literal: nothing inside is expanded. */
export function psQuote(s: string): string {
  return `'${s.replaceAll("'", "''")}'`;
}

export interface EnableOptions extends TaskArgs {
  /** OBS folder to copy (binaries plus the seeded config). */
  source: string;
  /** The account the app runs as (DOMAIN\user): the task runs OBS for this user. */
  user: string;
  version: string;
  /** The elevated script writes "ok" or its error here. */
  resultFile: string;
}

export function enableScript(o: EnableOptions): string {
  const root = elevatedRoot();
  const dst = elevatedObsDir();
  const exe = obsExeIn(dst);
  const skip = ['logs', 'crashes', 'updates'].map((d) => psQuote(join(o.source, 'config', 'obs-studio', d)));
  return `
$ErrorActionPreference = 'Stop'
try {
  Stop-ScheduledTask -TaskName ${psQuote(TASK_NAME)} -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 500
  New-Item -ItemType Directory -Force ${psQuote(dst)} | Out-Null
  & robocopy.exe ${psQuote(o.source)} ${psQuote(dst)} /MIR /R:2 /W:1 /NFL /NDL /NJH /NJS /NP /XD ${skip.join(' ')} /XF obs-managed.log managed.pid | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "copying OBS failed (robocopy exit code $LASTEXITCODE)" }
  & icacls.exe ${psQuote(root)} /reset /T /Q | Out-Null
  Set-Content -Path ${psQuote(join(root, 'VERSION'))} -Value ${psQuote(o.version)} -Encoding ascii
  $action = New-ScheduledTaskAction -Execute ${psQuote(exe)} -Argument ${psQuote(taskArguments(o))} -WorkingDirectory ${psQuote(join(dst, 'bin', '64bit'))}
  $principal = New-ScheduledTaskPrincipal -UserId ${psQuote(o.user)} -LogonType Interactive -RunLevel Highest
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -Priority 4
  Register-ScheduledTask -TaskName ${psQuote(TASK_NAME)} -Description ${psQuote(`Runs OBS as admin for ${APP.displayName} game capture. Turn it off in ${APP.displayName} settings.`)} -Action $action -Principal $principal -Settings $settings -Force | Out-Null${removeLegacyCopy()}
  'ok' | Out-File -Encoding utf8 ${psQuote(o.resultFile)}
  exit 0
} catch {
  "$_" | Out-File -Encoding utf8 ${psQuote(o.resultFile)}
  exit 2
}`;
}

export function disableScript(resultFile: string): string {
  return `
$ErrorActionPreference = 'Stop'
try {
  Stop-ScheduledTask -TaskName ${psQuote(TASK_NAME)} -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName ${psQuote(TASK_NAME)} -Confirm:$false -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 1
  if (Test-Path ${psQuote(elevatedRoot())}) { Remove-Item -Recurse -Force ${psQuote(elevatedRoot())} }${removeLegacyCopy()}
  'ok' | Out-File -Encoding utf8 ${psQuote(resultFile)}
  exit 0
} catch {
  "$_" | Out-File -Encoding utf8 ${psQuote(resultFile)}
  exit 2
}`;
}

export class ElevationCancelled extends Error {
  constructor() {
    super('Windows did not get permission (the admin prompt was cancelled). Nothing was changed.');
  }
}

/**
 * Runs a PowerShell script as admin: one UAC prompt. The script reports
 * through `resultFile`, since an elevated process's output can't be piped back.
 */
export async function runElevated(script: string, resultFile: string): Promise<void> {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const outer =
    `try { $p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden ` +
    `-ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand','${encoded}'; exit $p.ExitCode } ` +
    `catch { exit ${UAC_CANCELLED} }`;
  const { rm, readFile } = await import('node:fs/promises');
  await rm(resultFile, { force: true });
  let code = 0;
  try {
    await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', outer], {
      windowsHide: true,
      timeout: 10 * 60_000,
    });
  } catch (err) {
    code = Number((err as { code?: unknown }).code) || 1;
  }
  if (code === UAC_CANCELLED) throw new ElevationCancelled();
  const result = (await readFile(resultFile, 'utf8').catch(() => '')).replace(/^\uFEFF/, '').trim();
  if (code !== 0 || result !== 'ok') {
    throw new Error(result || `the admin setup exited with code ${code}`);
  }
}
