import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { DockerMavenTestRunner } from '../../../src/infrastructure/build/docker-maven-test-runner.ts';
import { containerUser, SANDBOX_IMAGE } from '../../../src/infrastructure/build/docker-sandbox.ts';
import { ProcessRunner } from '../../../src/infrastructure/process/process-runner.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { ScriptedRunner } from '../../support/scripted-runner.ts';

const REPO = resolve('/repo');
const M2 = resolve('/m2-host');
const OPTIONS = { repoPath: REPO, localRepository: M2 };
const MISSING =
  '[ERROR] Cannot access central (https://repo.maven.apache.org/maven2) in offline mode and the artifact a:b:jar:1 has not been downloaded from it before.';

type Result = ConstructorParameters<typeof ScriptedRunner>[0];

/** The adapter on a runner that first answers the removal of a leftover container. */
function runnerGiving(...results: Result[]): ScriptedRunner {
  return new ScriptedRunner({ exitCode: 1, stderr: 'No such container' }, ...results);
}

describe('DockerMavenTestRunner', () => {
  it('runs Maven offline in a container with every limit', async () => {
    const runner = runnerGiving({ stdout: 'Tests run: 3' });

    const result = await new DockerMavenTestRunner(runner, OPTIONS).run();

    expect(result).toEqual({ status: 'PASSED', output: 'Tests run: 3' });
    const request = runner.requests[1]!;
    const name = request.args[request.args.indexOf('--name') + 1] ?? '';
    expect(name).toMatch(/^nightshift-tests-[0-9a-f]{12}$/);
    expect(request.command).toBe('docker');
    expect(request.args).toEqual([
      ...['run', '--rm', '--init', '--pull', 'never', '--name', name],
      ...['--network', 'none', '--read-only'],
      ...['--cap-drop', 'ALL', '--security-opt', 'no-new-privileges'],
      ...['--cpus', '4', '--memory', '3g', '--memory-swap', '3g', '--pids-limit', '512'],
      ...[
        '--user',
        containerUser(process.getuid?.(), process.getgid?.()),
        '--env',
        'HOME=/tmp',
        '--workdir',
        '/workspace',
      ],
      ...['--tmpfs', '/tmp:rw,exec,nosuid,nodev,mode=1777,size=512m'],
      ...['--tmpfs', '/workspace/target:rw,nosuid,nodev,mode=1777,size=512m'],
      ...['--mount', `type=bind,source=${REPO},target=/workspace`],
      ...['--mount', `type=bind,source=${join(REPO, '.git')},target=/workspace/.git,readonly`],
      ...['--mount', `type=bind,source=${M2},target=/m2,readonly`],
      ...['--entrypoint', 'timeout', SANDBOX_IMAGE, '--kill-after=10', '600'],
      ...['mvn', '-o', '--batch-mode', '--no-transfer-progress', '-Dmaven.repo.local=/m2', 'test'],
    ]);
  });

  it('uses exactly the pinned image', () => {
    expect(SANDBOX_IMAGE).toBe(
      'maven:3.9-eclipse-temurin-17@sha256:1a352420f7aba21f5ad08df31bab55f74c013fb491f1ae8ab1dd7ff9ed698584',
    );
  });

  it.each([
    [undefined, undefined, '1000:1000'],
    [0, 0, '1000:1000'],
    [1001, 1002, '1001:1002'],
  ])('never runs as root: user %j, group %j is %s', (uid, gid, user) => {
    expect(containerUser(uid, gid)).toBe(user);
  });

  it('lets a comma in a path add no option to a mount', async () => {
    const runner = runnerGiving({});
    const localRepository = `${M2},readonly=false`;

    await new DockerMavenTestRunner(runner, { repoPath: REPO, localRepository }).run();

    expect(runner.requests[1]?.args).toContain(
      `type=bind,"source=${localRepository}",target=/m2,readonly`,
    );
  });

  it('waits a minute longer than the limit inside the container, and passes no variable on', async () => {
    const runner = runnerGiving({});

    await new DockerMavenTestRunner(runner, OPTIONS).run();

    expect(runner.requests[1]?.timeoutMs).toBe(660_000);
    expect(runner.requests[1]?.env).toBeUndefined();
  });

  it('removes what an earlier run left behind, under one name per target', async () => {
    const runner = runnerGiving({}, {}, {}, {}, {});

    await new DockerMavenTestRunner(runner, OPTIONS).run();
    await new DockerMavenTestRunner(runner, OPTIONS).run();
    await new DockerMavenTestRunner(runner, { ...OPTIONS, repoPath: resolve('/other') }).run();

    const removed = [0, 2, 4].map((index) => runner.requests.at(index)?.args ?? []);
    expect(removed[0]?.slice(0, 2)).toEqual(['rm', '--force']);
    expect(runner.requests[1]?.args).toContain(removed[0]?.[2]);
    expect(removed[1]).toEqual(removed[0]);
    expect(removed[2]).not.toEqual(removed[0]);
  });

  it.each([1, 137, 143])(
    'reads exit code %i as FAILED, with the errors first',
    async (exitCode) => {
      const stdout = '[INFO] Building\n[ERROR] AppTest.twice:12 expected 4';
      const runner = runnerGiving({ exitCode, stdout });

      expect(await new DockerMavenTestRunner(runner, OPTIONS).run()).toEqual({
        status: 'FAILED',
        output: `[ERROR] AppTest.twice:12 expected 4\n\nFull output:\n${stdout}`,
      });
    },
  );

  it('says how to fetch what Maven misses offline', async () => {
    const runner = runnerGiving({ exitCode: 1, stdout: MISSING });

    const { status, output } = await new DockerMavenTestRunner(runner, OPTIONS).run();

    expect(status).toBe('FAILED');
    expect(output).toMatch(
      /^Maven needs files .* offline.*npm start -- prefetch\n\n\[ERROR\] Cannot/,
    );
  });

  it('reads the limit inside the container as TIMED_OUT', async () => {
    const runner = runnerGiving({ exitCode: 124, stdout: 'Running' });

    expect(await new DockerMavenTestRunner(runner, OPTIONS).run()).toEqual({
      status: 'TIMED_OUT',
      output: 'Running',
    });
    expect(runner.requests).toHaveLength(2);
  });

  it('removes the container when Docker itself does not come back', async () => {
    const runner = runnerGiving({ status: 'TIMED_OUT', exitCode: null, stdout: 'Running' }, {});

    const { status } = await new DockerMavenTestRunner(runner, OPTIONS).run();

    expect(status).toBe('TIMED_OUT');
    expect(runner.requests[2]?.args).toEqual(runner.requests[0]?.args);
  });

  it.each([125, 126, 127])(
    'never reads exit code %i, a failure of Docker, as a failed test',
    async (exitCode) => {
      const runner = runnerGiving({ exitCode, stderr: 'docker: No such image: maven' });

      const error = await rejectionOf(new DockerMavenTestRunner(runner, OPTIONS).run());

      expect(error).toMatchObject({ name: 'PermanentError', code: 'DOCKER_FAILED' });
      expect((error as Error).message).toContain('No such image: maven');
      expect((error as Error).message).toContain('npm start -- doctor');
    },
  );

  it('never reads a run that was stopped as a verdict', async () => {
    const runner = runnerGiving({ status: 'INTERRUPTED', exitCode: null });

    expect(await rejectionOf(new DockerMavenTestRunner(runner, OPTIONS).run())).toMatchObject({
      code: 'INTERRUPTED',
    });
  });

  it('throws when Docker is not installed, and runs nothing on this machine instead', async () => {
    const runner = new ProcessRunner({ env: { PATH: '' } });

    expect(await rejectionOf(new DockerMavenTestRunner(runner, OPTIONS).run())).toMatchObject({
      code: 'BINARY_NOT_FOUND',
      message: 'docker was not found in any PATH folder',
    });
  });
});
