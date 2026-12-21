import { describe, expect, it } from 'vitest';

import { SANDBOX_IMAGE } from '../../../src/infrastructure/build/docker-sandbox.ts';
import { ProcessRunner } from '../../../src/infrastructure/process/process-runner.ts';
import { dockerChecks } from '../../../src/infrastructure/setup/docker-checks.ts';
import { runChecks } from '../../../src/infrastructure/setup/setup-check.ts';
import { ScriptedRunner } from '../../support/scripted-runner.ts';

const STOPPED = { exitCode: 1, stderr: 'error during connect: the pipe cannot be found' };

describe('dockerChecks', () => {
  it('pass when Docker answers and has the pinned image', async () => {
    const runner = new ScriptedRunner({ stdout: '27.0.3\n' }, { stdout: 'sha256:abc\n' });

    expect(await runChecks(dockerChecks(runner))).toEqual([
      { name: 'docker', ok: true, detail: 'server 27.0.3 is running' },
      { name: 'test image', ok: true, detail: 'the pinned image is present' },
    ]);
    expect(runner.requests[1]?.args).toContain(SANDBOX_IMAGE);
  });

  it('say how to get the image when it is missing', async () => {
    const missing = { exitCode: 1, stderr: 'Error response from daemon: No such image: maven' };
    const runner = new ScriptedRunner({ stdout: '27.0.3' }, missing);

    expect((await runChecks(dockerChecks(runner)))[1]).toEqual({
      name: 'test image',
      ok: false,
      detail: 'the pinned image is missing; run: npm start -- prefetch',
    });
  });

  it('say that Docker is not running, and do not call the image missing', async () => {
    const results = await runChecks(dockerChecks(new ScriptedRunner(STOPPED, STOPPED)));

    expect(results.map(({ ok }) => ok)).toEqual([false, false]);
    for (const { detail } of results) {
      expect(detail).toMatch(/^Docker does not answer; start Docker .*: error during connect/);
    }
  });

  it('fail when Docker hangs', async () => {
    const hangs = { status: 'TIMED_OUT', exitCode: null } as const;

    const [docker] = await runChecks(dockerChecks(new ScriptedRunner(hangs, hangs)));

    expect(docker).toMatchObject({ ok: false, detail: 'docker version did not finish in 60 s' });
  });

  it('fail when Docker is not installed', async () => {
    const [docker] = await runChecks(dockerChecks(new ProcessRunner({ env: { PATH: '' } })));

    expect(docker).toEqual({
      name: 'docker',
      ok: false,
      detail: 'docker was not found in any PATH folder',
    });
  });
});
