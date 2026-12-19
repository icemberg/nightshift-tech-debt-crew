import { describe, expect, it } from 'vitest';

import { ProcessRunner } from '../../../src/infrastructure/process/process-runner.ts';
import { ghLoginCheck, toolCheck } from '../../../src/infrastructure/setup/tool-checks.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { canaryMarker } from '../../support/canary-secrets.ts';
import { ScriptedRunner } from '../../support/scripted-runner.ts';

const NOTHING_ON_PATH = new ProcessRunner({ env: { PATH: '' } });

describe('toolCheck', () => {
  it('gives the first line of the version', async () => {
    const runner = new ScriptedRunner({ stdout: 'Apache Maven 3.9.6\r\nMaven home: /opt\r\n' });

    expect(await toolCheck(runner, 'mvn').run()).toBe('Apache Maven 3.9.6');
    expect(runner.requests[0]).toMatchObject({ command: 'mvn', args: ['--version'] });
  });

  it('also gives the tool the arguments the crew always uses', async () => {
    const runner = new ScriptedRunner({ stdout: 'Apache Maven 3.9.6' });

    await toolCheck(runner, 'mvn', ['-Dmaven.repo.local=/m2']).run();

    expect(runner.requests[0]?.args).toEqual(['-Dmaven.repo.local=/m2', '--version']);
  });

  it.each(['tirion', 'git', 'mvn'])('fails when %s is not on PATH', async (tool) => {
    expect(await rejectionOf(toolCheck(NOTHING_ON_PATH, tool).run())).toMatchObject({
      code: 'BINARY_NOT_FOUND',
      message: `${tool} was not found in any PATH folder`,
    });
  });

  it.each([
    [
      'TOOL_FAILED',
      'mvn --version failed (exit 1): JAVA_HOME is not set',
      { exitCode: 1, stderr: 'JAVA_HOME is not set\n' },
    ],
    ['TOOL_FAILED', 'mvn --version failed (exit 1): Oops', { exitCode: 1, stdout: 'Oops' }],
    [
      'TOOL_TIMEOUT',
      'mvn --version did not finish in 60 s',
      { status: 'TIMED_OUT', exitCode: null },
    ],
    [
      'INTERRUPTED',
      'mvn was stopped because the crew is stopping',
      { status: 'INTERRUPTED', exitCode: null },
    ],
  ] as const)('reports %s: %s', async (code, message, result) => {
    const error = await rejectionOf(toolCheck(new ScriptedRunner(result), 'mvn').run());

    expect(error).toMatchObject({ code, message });
  });
});

describe('ghLoginCheck', () => {
  it('passes with a stored login, and repeats nothing gh printed', async () => {
    const marker = canaryMarker('gh');
    const runner = new ScriptedRunner({ stdout: `Token: ${marker}` });

    expect(await ghLoginCheck(runner).run()).toBe('logged in to github.com');
    expect(runner.requests[0]).toMatchObject({
      command: 'gh',
      args: ['auth', 'status', '--hostname', 'github.com'],
    });
  });

  it('fails when gh is not on PATH', async () => {
    expect(await rejectionOf(ghLoginCheck(NOTHING_ON_PATH).run())).toMatchObject({
      code: 'BINARY_NOT_FOUND',
    });
  });

  it.each(['You are not logged into any GitHub hosts.', 'The token in keyring is invalid.', ''])(
    'says how to log in when gh says %j',
    async (stderr) => {
      const runner = new ScriptedRunner({ exitCode: 1, stderr });

      expect(await rejectionOf(ghLoginCheck(runner).run())).toMatchObject({
        code: 'GH_AUTH',
        message: 'gh has no working login for github.com; run: gh auth login',
      });
    },
  );

  it('does not blame the login when GitHub cannot be reached', async () => {
    const runner = new ScriptedRunner({ exitCode: 1, stderr: 'error connecting to github.com' });

    expect(await rejectionOf(ghLoginCheck(runner).run())).toMatchObject({
      name: 'TransientError',
      code: 'GH_UNAVAILABLE',
    });
  });
});
