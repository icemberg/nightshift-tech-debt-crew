import { delimiter, join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { PermanentError } from '../../../src/domain/errors.ts';
import {
  ProcessRunner,
  type ProcessRequest,
} from '../../../src/infrastructure/process/process-runner.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import {
  installFakeBinaries,
  pathStartingWith,
  writeLauncher,
  type FakeBinaries,
} from '../../support/bin/fake-binaries.ts';
import { realPath, writeText } from '../../support/harness-fs.ts';
import { ConnectionWatcher, writeScript } from '../../support/process-scripts.ts';
import { TempFolders } from '../../support/temp-folders.ts';

const NODE = process.execPath;
const ON_WINDOWS = process.platform === 'win32';
// Spaces, parentheses, trailing backslashes, empty text and Unicode: safe for a launcher too.
const TRICKY_ARGS = [
  '-Dtest=A,B',
  'a (b) c',
  'C:\\dir\\',
  '',
  "it's",
  'caf\u00E9 \u4E2D',
  '$HOME',
  '*;`',
];

async function errorCodeOf(promise: Promise<unknown>): Promise<string> {
  const error = await rejectionOf(promise);
  expect(error).toBeInstanceOf(PermanentError);
  return (error as PermanentError).code;
}

describe('ProcessRunner', { timeout: 60_000 }, () => {
  const folders = new TempFolders();
  const runner = new ProcessRunner({ env: process.env });
  let fakes: FakeBinaries | undefined;
  let watcher: ConnectionWatcher | undefined;

  afterEach(async () => {
    await watcher?.close();
    watcher = undefined;
    fakes?.cleanup();
    fakes = undefined;
    folders.removeAll();
  });

  function request(overrides: Partial<ProcessRequest>): ProcessRequest {
    return { command: NODE, args: [], cwd: folders.create('run'), timeoutMs: 30_000, ...overrides };
  }

  describe('running a program', () => {
    it('passes the exact arguments, with no shell to act on them', async () => {
      const script = writeScript(folders.create('script'), 'show-args');
      const args = [...TRICKY_ARGS, '%PATH%', 'a & b | c > d', '"quoted"', '$(whoami)'];

      const result = await runner.run(request({ args: [script, ...args] }));

      expect(JSON.parse(result.stdout)).toEqual(args);
    });

    it('runs a launcher such as mvn with the exact arguments in the given folder', async () => {
      fakes = installFakeBinaries({ mvn: { rules: [{ args: [], exitCode: 0 }] } });
      const cwd = folders.create('run');

      await runner.run(request({ command: 'mvn', args: TRICKY_ARGS, cwd, env: fakes.extraEnv }));

      expect(fakes.calls()).toEqual([{ bin: 'mvn', args: TRICKY_ARGS, cwd: realPath(cwd) }]);
    });

    it.each([0, 1, 75, 143])('reports exit code %i with both outputs', async (exitCode) => {
      const rule = { args: ['test'], exitCode, stdout: 'out', stderr: 'err' };
      fakes = installFakeBinaries({ mvn: { rules: [rule] } });

      const result = await runner.run(
        request({ command: 'mvn', args: ['test'], env: fakes.extraEnv }),
      );

      expect(result).toEqual({
        status: 'EXITED',
        exitCode,
        stdout: 'out',
        stderr: 'err',
        truncated: false,
      });
    });

    it('gives the process an empty stdin, so a prompt cannot hang the night', async () => {
      const script = writeScript(folders.create('script'), 'read-stdin');

      const result = await runner.run(request({ args: [script] }));

      expect(result.stdout).toContain('stdin ended: ""');
    });

    it('keeps only the end of output over the limit, and says so', async () => {
      const small = new ProcessRunner({ env: process.env, maxOutputBytes: 10 });
      const code = "process.stdout.write('a'.repeat(50) + '0123456789'); process.stderr.write('e')";

      const result = await small.run(request({ args: ['-e', code] }));

      expect(result).toMatchObject({ stdout: '0123456789', stderr: 'e', truncated: true });
    });
  });

  describe('finding the program', () => {
    it('never runs a program planted in the working folder', async () => {
      const cwd = folders.create('run');
      writeLauncher(cwd, 'planted', [NODE, '--version']);
      const env = { PATH: ['.', '', 'relative'].join(delimiter) };

      expect(await errorCodeOf(runner.run(request({ command: 'planted', cwd, env })))).toBe(
        'BINARY_NOT_FOUND',
      );
    });

    it.runIf(ON_WINDOWS)('stops a launcher from picking a planted program up', async () => {
      const binDir = folders.create('bin');
      const cwd = folders.create('run');
      writeText(join(binDir, 'outer.cmd'), '@echo off\r\nplanted\r\n');
      writeText(join(cwd, 'planted.cmd'), '@echo hijacked\r\n');
      const env = { PATH: pathStartingWith(binDir) };

      const result = await runner.run(request({ command: 'outer', cwd, env }));

      expect(result.stdout).not.toContain('hijacked');
      expect(result.exitCode).not.toBe(0);
    });

    it.each(['./planted', 'bin/planted', ''])(
      'refuses the relative command %j',
      async (command) => {
        expect(await errorCodeOf(runner.run(request({ command })))).toBe('BINARY_NOT_FOUND');
      },
    );

    it('reports a missing program, and a folder with its name', async () => {
      const binDir = folders.create('bin');
      writeText(join(binDir, ON_WINDOWS ? 'tool.exe' : 'tool', 'file.txt'), 'x');
      const env = { PATH: binDir };

      expect(await errorCodeOf(runner.run(request({ command: 'tool', env })))).toBe(
        'BINARY_NOT_FOUND',
      );
    });

    it('finds nothing without a PATH', async () => {
      const bare = new ProcessRunner({ env: {} });

      expect(await errorCodeOf(bare.run(request({ command: 'node' })))).toBe('BINARY_NOT_FOUND');
    });
  });

  describe('when the program cannot start', () => {
    it('reports a working folder that does not exist', async () => {
      const cwd = join(folders.create('run'), 'missing');

      expect(await errorCodeOf(runner.run(request({ cwd })))).toBe('PROCESS_START_FAILED');
    });

    it('reports an argument no program can receive', async () => {
      expect(await errorCodeOf(runner.run(request({ args: ['a\0b'] })))).toBe(
        'PROCESS_START_FAILED',
      );
    });
  });

  describe('timeouts', () => {
    it.each(['program', 'launcher'])('kill the %s and everything it started', async (kind) => {
      watcher = await ConnectionWatcher.start();
      const binDir = folders.create('bin');
      const script = writeScript(binDir, 'tree');
      writeLauncher(binDir, 'tree', [NODE, script]);
      const target =
        kind === 'program'
          ? { command: NODE, args: [script, watcher.port, 'stay'] }
          : {
              command: 'tree',
              args: [watcher.port, 'stay'],
              env: { PATH: pathStartingWith(binDir) },
            };

      const result = await runner.run(request({ ...target, timeoutMs: 5_000 }));

      expect(result).toMatchObject({ status: 'TIMED_OUT', exitCode: null });
      // Only the grandchild connects; this resolves once the OS has ended it.
      await watcher.firstConnectionClosed;
    });

    it('does not wait for a process the program left behind holding its output', async () => {
      watcher = await ConnectionWatcher.start();
      const script = writeScript(folders.create('script'), 'tree');

      const result = await runner.run(request({ args: [script, watcher.port, 'leave'] }));

      expect(result).toMatchObject({ status: 'EXITED', exitCode: 0 });
    });
  });
});
