import { afterEach, describe, expect, it } from 'vitest';

import { MavenTestRunner } from '../../../src/infrastructure/build/maven-test-runner.ts';
import { ProcessRunner } from '../../../src/infrastructure/process/process-runner.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { installFakeBinaries, type FakeBinaries } from '../../support/bin/fake-binaries.ts';
import { runnerWith } from '../../support/fake-tools.ts';
import { realPath } from '../../support/harness-fs.ts';
import { ScriptedRunner } from '../../support/scripted-runner.ts';
import { TempFolders } from '../../support/temp-folders.ts';

describe('MavenTestRunner', { timeout: 60_000 }, () => {
  const folders = new TempFolders();
  let fakes: FakeBinaries | undefined;

  afterEach(() => {
    fakes?.cleanup();
    fakes = undefined;
    folders.removeAll();
  });

  it('runs the mvn launcher in the target repository with the exact arguments', async () => {
    fakes = installFakeBinaries({
      mvn: { rules: [{ args: [], exitCode: 0, stdout: 'Tests run: 3' }] },
    });
    const repoPath = folders.create('target');

    const result = await new MavenTestRunner(runnerWith(fakes), { repoPath }).run();

    expect(result).toEqual({ status: 'PASSED', output: 'Tests run: 3' });
    expect(fakes.calls()).toEqual([
      {
        bin: 'mvn',
        args: ['--batch-mode', '--no-transfer-progress', 'test'],
        cwd: realPath(repoPath),
      },
    ]);
  });

  it('keeps downloads in the local repository it is given', async () => {
    const runner = new ScriptedRunner({ exitCode: 0 });
    const options = { repoPath: '/repo', localRepository: 'C:\\NightShift\\m2' };

    await new MavenTestRunner(runner, options).run();

    expect(runner.requests[0]?.args).toEqual([
      '--batch-mode',
      '--no-transfer-progress',
      '-Dmaven.repo.local=C:\\NightShift\\m2',
      'test',
    ]);
  });

  it('adds no variable to the environment and allows ten minutes', async () => {
    const runner = new ScriptedRunner({ exitCode: 0 });

    await new MavenTestRunner(runner, { repoPath: '/repo' }).run();

    expect(runner.requests[0]?.env).toBeUndefined();
    expect(runner.requests[0]?.timeoutMs).toBe(600_000);
  });

  it.each([1, 137, null])('reads exit code %j as FAILED', async (exitCode) => {
    const runner = new ScriptedRunner({ exitCode });

    const { status } = await new MavenTestRunner(runner, { repoPath: '/repo' }).run();

    expect(status).toBe('FAILED');
  });

  it('puts the error lines first, as only the start of a long output is kept', async () => {
    const stdout = '[INFO] Building\r\n[ERROR] AppTest.twice:12 expected 4\r\n[INFO] Done';
    const runner = new ScriptedRunner({ exitCode: 1, stdout, stderr: '[ERROR] on stderr' });

    const { output } = await new MavenTestRunner(runner, { repoPath: '/repo' }).run();

    expect(output).toBe(
      `[ERROR] AppTest.twice:12 expected 4\n[ERROR] on stderr\n\nFull output:\n${stdout}\n[ERROR] on stderr`,
    );
  });

  it('reports a build that hangs as TIMED_OUT with what it printed', async () => {
    const runner = new ScriptedRunner({ status: 'TIMED_OUT', exitCode: null, stdout: 'Running' });

    const result = await new MavenTestRunner(runner, { repoPath: '/repo' }).run();

    expect(result).toEqual({ status: 'TIMED_OUT', output: 'Running' });
  });

  it('never reads a build that was stopped as a verdict', async () => {
    const runner = new ScriptedRunner({ status: 'INTERRUPTED', exitCode: null, stdout: 'Running' });
    const maven = new MavenTestRunner(runner, { repoPath: '/repo' });

    expect(await rejectionOf(maven.run())).toMatchObject({
      name: 'PermanentError',
      code: 'INTERRUPTED',
    });
  });

  it('throws when Maven is not installed', async () => {
    const runner = new ProcessRunner({ env: { PATH: folders.create('empty-path') } });
    const maven = new MavenTestRunner(runner, { repoPath: folders.create('target') });

    expect(await rejectionOf(maven.run())).toMatchObject({ code: 'BINARY_NOT_FOUND' });
  });
});
