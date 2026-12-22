import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { cronLine } from '../../../src/infrastructure/autostart/cron-line.ts';
import type { Program } from '../../../src/infrastructure/autostart/program.ts';
import { WindowsTask, taskXml } from '../../../src/infrastructure/autostart/windows-task.ts';
import type {
  ProcessRequest,
  ProcessResult,
} from '../../../src/infrastructure/process/process-runner.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { readUtf16, readText } from '../../support/harness-fs.ts';
import { ScriptedRunner } from '../../support/scripted-runner.ts';

const GOLDEN = readText(
  fileURLToPath(new URL('../../support/fixtures/autostart/task.xml', import.meta.url)),
);
const CONHOST = 'C:\\Windows\\System32\\conhost.exe';

const PROGRAM: Program = {
  os: 'win32',
  node: 'C:\\Program Files\\nodejs\\node.exe',
  args: ['--env-file=.env'],
  script: 'D:\\R&D\\Night Shift\\src\\bootstrap\\main.ts',
  folder: 'D:\\R&D\\Night Shift',
};

const UNSAFE = ['a"b', 'a%PATH%b', 'a$(Arg0)b', 'a\nb', 'a\u0000b', 'a\\'];

describe('the scheduled task', () => {
  it('has exactly this XML: no window, no password, no administrator rights, one at a time', () => {
    expect(taskXml(PROGRAM, CONHOST)).toBe(GOLDEN);
  });

  it.each(UNSAFE)('refuses %j, which Windows would read as something else', (text) => {
    for (const unsafe of [
      { ...PROGRAM, node: text },
      { ...PROGRAM, script: text },
      { ...PROGRAM, folder: text },
      { ...PROGRAM, args: [text] },
    ]) {
      expect(() => taskXml(unsafe, CONHOST)).toThrow(
        expect.objectContaining({ code: 'AUTOSTART_UNSAFE_PATH' }),
      );
    }
  });

  it('is registered from a file in UTF-16, under a name of its own for each set of settings', async () => {
    const files: string[] = [];
    class ReadingRunner extends ScriptedRunner {
      public override run(request: ProcessRequest): Promise<ProcessResult> {
        files.push(readUtf16(request.args[request.args.indexOf('/XML') + 1] ?? ''));
        return super.run(request);
      }
    }
    const runner = new ReadingRunner({}, {});

    await new WindowsTask(runner, PROGRAM).install();
    await new WindowsTask(runner, { ...PROGRAM, args: ['--env-file=other.env'] }).install();

    expect(files[0]).toContain('"resume"');
    const names = runner.requests.map(({ args }) => args[args.indexOf('/TN') + 1]);
    expect(names[0]).toMatch(/^NightShift resume [0-9a-f]{8}$/);
    expect(names[1]).not.toBe(names[0]);
    expect(runner.requests[0]?.args.slice(0, 1)).toEqual(['/Create']);
    expect(runner.requests[0]?.args).toContain('/F');
  });

  it('says so when Windows refuses it', async () => {
    const runner = new ScriptedRunner({ exitCode: 1, stderr: 'ERROR: Access is denied.' });

    expect(await rejectionOf(new WindowsTask(runner, PROGRAM).install())).toMatchObject({
      code: 'AUTOSTART_FAILED',
      message: expect.stringContaining('Access is denied') as unknown,
    });
  });

  it.each([
    ['is not there', { exitCode: 1 }, 'NOT_INSTALLED'],
    ['starts without a window', { stdout: GOLDEN }, 'HEADLESS'],
    ['shows a window', { stdout: GOLDEN.replace('--headless ', '') }, 'SHOWS_A_WINDOW'],
    [
      'starts another program',
      { stdout: GOLDEN.replace(CONHOST, 'C:\\Windows\\System32\\cmd.exe') },
      'SHOWS_A_WINDOW',
    ],
  ])('has a status when it %s', async (_what, result, expected) => {
    expect(await new WindowsTask(new ScriptedRunner(result), PROGRAM).status()).toBe(expected);
  });

  it('is removed, and is fine when it was never there', async () => {
    const there = new ScriptedRunner({ stdout: GOLDEN }, {});
    const missing = new ScriptedRunner({ exitCode: 1 });

    expect(await new WindowsTask(there, PROGRAM).remove()).toBe(true);
    expect(await new WindowsTask(missing, PROGRAM).remove()).toBe(false);
    expect(there.requests[1]?.args.slice(0, 1)).toEqual(['/Delete']);
  });
});

describe('the cron line', () => {
  const linux: Program = {
    os: 'linux',
    node: '/usr/bin/node',
    args: ['--env-file=.env'],
    script: '/srv/night shift/src/bootstrap/main.ts',
    folder: '/srv/night shift',
  };

  it('runs resume every five minutes with the same PATH, folder and arguments', () => {
    expect(cronLine(linux, '/usr/bin:/opt/bin')).toBe(
      "*/5 * * * * cd '/srv/night shift' && PATH='/usr/bin:/opt/bin' '/usr/bin/node' '--env-file=.env' '/srv/night shift/src/bootstrap/main.ts' 'resume' >/dev/null 2>&1",
    );
  });

  it.each(["a'b", 'a%b', 'a\nb'])('refuses %j, which cron or the shell would read', (text) => {
    expect(() => cronLine({ ...linux, folder: text }, '/usr/bin')).toThrow(
      expect.objectContaining({ code: 'AUTOSTART_UNSAFE_PATH' }),
    );
  });
});
