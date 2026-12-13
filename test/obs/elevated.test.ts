import { describe, expect, it, vi } from 'vitest';
import {
  disableScript,
  elevatedRoot,
  elevatedRootOf,
  enableScript,
  isTaskOutdated,
  legacyElevatedRoot,
  parseTaskXml,
  psQuote,
  taskArguments,
  taskInstall,
  TASK_NAME,
} from '../../src/obs/elevated.js';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const args = {
  port: 4466,
  password: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
  collection: 'League Recorder',
  profile: 'League Recorder',
  scene: 'League Recorder',
};

/** What `schtasks /query /xml` prints for the registered task. */
function taskXml(command: string, argumentsAttr: string): string {
  const esc = (s: string) => s.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <Principals><Principal id="Author"><UserId>S-1-5-21-1</UserId><RunLevel>HighestAvailable</RunLevel></Principal></Principals>
  <Actions Context="Author">
    <Exec>
      <Command>${esc(command)}</Command>
      <Arguments>${esc(argumentsAttr)}</Arguments>
      <WorkingDirectory>C:\\Program Files\\League Recorder\\obs\\bin\\64bit</WorkingDirectory>
    </Exec>
  </Actions>
</Task>`;
}

describe('game capture task', () => {
  it('reads exe, port and password back from the task definition', () => {
    const exe = 'C:\\Program Files\\League Recorder\\obs\\bin\\64bit\\obs64.exe';
    expect(parseTaskXml(taskXml(exe, taskArguments(args)))).toEqual({ exe, port: 4466, password: args.password });
  });

  it('rejects a task without the WebSocket arguments', () => {
    expect(parseTaskXml(taskXml('C:\\x\\obs64.exe', '--portable'))).toBeNull();
    expect(parseTaskXml('not xml')).toBeNull();
  });

  it('quotes names in the OBS command line', () => {
    expect(taskArguments({ ...args, scene: 'My "Scene"' })).toContain('--scene "My Scene"');
  });
});

describe('game capture folder', () => {
  it('is not the folder Setup.exe installs the app into for all users', () => {
    expect(elevatedRoot()).not.toBe(legacyElevatedRoot());
    expect(elevatedRoot().endsWith('League Recorder OBS')).toBe(true);
  });

  it('gives a dev build its own task and folder, and leaves the old folder to the installed app', async () => {
    vi.resetModules();
    vi.stubEnv('LEAGUE_RECORDER_PROFILE', 'dev');
    try {
      const dev = await import('../../src/obs/elevated.js');
      expect(dev.TASK_NAME).toBe('League Recorder OBS (dev)');
      expect(dev.TASK_NAME).not.toBe(TASK_NAME);
      expect(dev.elevatedRoot().endsWith('League Recorder OBS (dev)')).toBe(true);
      const resultFile = 'C:\\r.txt';
      const enable = dev.enableScript({ ...args, source: 'C:\\s', user: 'PC\\u', version: '1', resultFile });
      for (const script of [dev.disableScript(resultFile), enable]) {
        expect(script).toContain(`-TaskName '${dev.TASK_NAME}'`);
        expect(script).not.toContain(`-TaskName '${TASK_NAME}'`);
        expect(script).not.toContain(psQuote(legacyElevatedRoot()));
      }
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it('finds the folder from the task exe', () => {
    const root = elevatedRoot();
    expect(elevatedRootOf(join(root, 'obs', 'bin', '64bit', 'obs64.exe'))).toBe(root);
  });

  it('calls a task in the old folder outdated, so turning it on again moves it', () => {
    const exe = join(legacyElevatedRoot(), 'obs', 'bin', '64bit', 'obs64.exe');
    expect(isTaskOutdated({ exe, port: 4466, password: 'x' }, '31.1.2')).toBe(true);
  });

  it("reports the task's own folder and version, not the current folder's", () => {
    // A task set up before the move: it runs from the old folder, and the new one may not exist.
    const old = mkdtempSync(join(tmpdir(), 'lr-task-'));
    try {
      mkdirSync(join(old, 'obs'));
      // Set-Content writes a trailing CRLF.
      writeFileSync(join(old, 'VERSION'), '31.1.2\r\n');
      const exe = join(old, 'obs', 'bin', '64bit', 'obs64.exe');
      expect(taskInstall({ exe, port: 4466, password: 'x' })).toEqual({ obsDir: join(old, 'obs'), version: '31.1.2' });
      rmSync(join(old, 'VERSION'));
      expect(taskInstall({ exe, port: 4466, password: 'x' }).version).toBeNull();
    } finally {
      rmSync(old, { recursive: true, force: true });
    }
  });

  it('removes only the OBS copy from the old folder, never the whole folder', () => {
    const legacy = psQuote(legacyElevatedRoot());
    const resultFile = 'C:\\r.txt';
    const enable = enableScript({ ...args, source: 'C:\\s', user: 'PC\\u', version: '1', resultFile });
    for (const script of [disableScript(resultFile), enable]) {
      expect(script).toContain(psQuote(join(legacyElevatedRoot(), 'obs')));
      expect(script).not.toContain(`Remove-Item -Recurse -Force ${legacy}`);
      // The old folder itself goes only when it is empty.
      expect(script).toContain(`-not (Get-ChildItem -Force ${legacy})`);
    }
  });
});

describe('elevated setup script', () => {
  it('quotes PowerShell literals so nothing inside is expanded', () => {
    expect(psQuote("it's $env:x")).toBe("'it''s $env:x'");
  });

  it('embeds paths and the user only as single-quoted literals', () => {
    const script = enableScript({
      ...args,
      source: "C:\\Users\\O'Brien $x\\AppData\\Local\\league-recorder\\obs",
      user: "PC\\O'Brien",
      version: '31.1.2',
      resultFile: 'C:\\logs\\result.txt',
    });
    expect(script).toContain("'C:\\Users\\O''Brien $x\\AppData\\Local\\league-recorder\\obs'");
    expect(script).toContain("-UserId 'PC\\O''Brien'");
    expect(script).toContain(`-TaskName '${TASK_NAME}'`);
    expect(script).toContain('-RunLevel Highest');
  });
});
