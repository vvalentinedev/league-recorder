import { describe, expect, it } from 'vitest';
import { enableScript, parseTaskXml, psQuote, taskArguments, TASK_NAME } from '../../src/obs/elevated.js';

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
