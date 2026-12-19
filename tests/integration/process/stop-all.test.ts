import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  ProcessRunner,
  type ProcessRequest,
  type ProcessResult,
} from '../../../src/infrastructure/process/process-runner.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import {
  installFakeBinaries,
  pathStartingWith,
  writeLauncher,
} from '../../support/bin/fake-binaries.ts';
import { ConnectionWatcher, writeScript } from '../../support/process-scripts.ts';
import { TempFolders } from '../../support/temp-folders.ts';

const NODE = process.execPath;
const ON_WINDOWS = process.platform === 'win32';

describe('ProcessRunner.stopAll', { timeout: 60_000 }, () => {
  const folders = new TempFolders();
  let watcher: ConnectionWatcher;

  beforeEach(async () => {
    watcher = await ConnectionWatcher.start();
  });

  afterEach(async () => {
    await watcher.close();
    folders.removeAll();
  });

  function request(overrides: Partial<ProcessRequest>): ProcessRequest {
    return { command: NODE, args: [], cwd: folders.create('run'), timeoutMs: 50_000, ...overrides };
  }

  /** Starts a script that connects to the watcher, and waits until it has. */
  async function started(
    runner: ProcessRunner,
    target: Partial<ProcessRequest>,
  ): Promise<{ readonly result: Promise<ProcessResult> }> {
    const result = runner.run(request(target));
    await watcher.firstConnected;
    return { result };
  }

  it.each(['program', 'launcher'])('ends a %s and everything it started', async (kind) => {
    const runner = new ProcessRunner({ env: process.env });
    const binDir = folders.create('bin');
    const script = writeScript(binDir, 'tree');
    writeLauncher(binDir, 'tree', [NODE, script]);
    const args = [watcher.port, 'stay'];
    const target =
      kind === 'program'
        ? { args: [script, ...args] }
        : { command: 'tree', args, env: { PATH: pathStartingWith(binDir) } };
    const { result } = await started(runner, target);

    await runner.stopAll('SIGINT');

    expect(await result).toMatchObject({ status: 'INTERRUPTED', exitCode: null });
    // Only the grandchild connects; this resolves once the OS has ended it.
    await watcher.firstConnectionClosed;
  });

  it('starts nothing afterwards', async () => {
    const fakes = installFakeBinaries({ mvn: { rules: [{ args: [], exitCode: 0 }] } });
    const runner = new ProcessRunner({ env: process.env });

    await runner.stopAll('SIGTERM');
    const error = await rejectionOf(
      runner.run(request({ command: 'mvn', args: ['test'], env: fakes.extraEnv })),
    );

    expect(error).toMatchObject({ name: 'PermanentError', code: 'INTERRUPTED' });
    expect(fakes.calls()).toEqual([]);
    fakes.cleanup();
  });

  it('leaves the result of a process that had already ended alone', async () => {
    const runner = new ProcessRunner({ env: process.env });

    const result = await runner.run(request({ args: ['--version'] }));
    await runner.stopAll('SIGINT');

    expect(result).toMatchObject({ status: 'EXITED', exitCode: 0 });
  });

  it.skipIf(ON_WINDOWS).each(['SIGINT', 'SIGTERM'] as const)(
    'passes %s on, so a process can finish and report',
    async (signal) => {
      const runner = new ProcessRunner({ env: process.env });
      const script = writeScript(folders.create('script'), 'signals');
      const { result } = await started(runner, { args: [script, watcher.port, 'obey'] });

      await runner.stopAll(signal);

      expect(await result).toMatchObject({
        status: 'INTERRUPTED',
        stdout: `stopped by ${signal}\n`,
      });
    },
  );

  it.skipIf(ON_WINDOWS)('kills a process that ignores the signal', async () => {
    const runner = new ProcessRunner({ env: process.env, stopGraceMs: 200 });
    const script = writeScript(folders.create('script'), 'signals');
    const { result } = await started(runner, { args: [script, watcher.port, 'ignore'] });

    await runner.stopAll('SIGINT');

    expect(await result).toMatchObject({ status: 'INTERRUPTED' });
    await watcher.firstConnectionClosed;
  });
});
