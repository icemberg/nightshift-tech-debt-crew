import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { DockerCli } from '../../src/infrastructure/build/docker-cli.ts';
import { DockerMavenTestRunner } from '../../src/infrastructure/build/docker-maven-test-runner.ts';
import { runInSandbox, SANDBOX_IMAGE } from '../../src/infrastructure/build/docker-sandbox.ts';
import { withDockerDesktop } from '../../src/infrastructure/process/docker-desktop.ts';
import { ProcessRunner } from '../../src/infrastructure/process/process-runner.ts';
import { writeText } from '../support/harness-fs.ts';
import { ScriptedRunner } from '../support/scripted-runner.ts';
import { TempFolders } from '../support/temp-folders.ts';

// The target's tests run code the model changed. Assume that code is hostile.

describe('the container for the tests of the target', () => {
  it('gets no network, and nothing of this machine but its three mounts', async () => {
    const runner = new ScriptedRunner({}, {});
    const options = { repoPath: resolve('/repo'), localRepository: resolve('/m2-host') };

    await new DockerMavenTestRunner(runner, options).run();

    const args = runner.requests[1]?.args ?? [];
    const valuesOf = (flag: string) => args.filter((_arg, index) => args[index - 1] === flag);
    expect(valuesOf('--network')).toEqual(['none']);
    expect(valuesOf('--mount').map((mount) => /target=.*$/.exec(mount)?.[0])).toEqual([
      'target=/workspace',
      'target=/workspace/.git,readonly',
      'target=/m2,readonly',
    ]);
    expect(valuesOf('--env')).toEqual(['HOME=/tmp']);
    const flags = args.slice(0, args.indexOf(SANDBOX_IMAGE)).join(' ');
    expect(flags).not.toMatch(/--privileged|--cap-add|--volume|-v |docker\.sock|--env-file|--pid /);
  });
});

const realRunner = new ProcessRunner({ env: withDockerDesktop(process.env) });
const docker = new DockerCli(realRunner);
// Never downloads the image: where it is missing, as in CI, there is nothing to run.
const hasImage = await docker.hasImage(SANDBOX_IMAGE).catch(() => false);

describe.skipIf(!hasImage)('the same container on real Docker', { timeout: 180_000 }, () => {
  const folders = new TempFolders();

  afterEach(() => {
    folders.removeAll();
  });

  it('cannot reach the network, the files of this machine, Docker, .git or the Maven repository', async () => {
    // The temp folder: on Windows it is inside the home folder of the user.
    const root = folders.create('sandbox');
    const secret = `secret-${randomUUID()}.txt`;
    writeText(join(root, secret), 'a sign-in');
    writeText(join(root, 'repo', '.git', 'config'), '[core]\n');
    writeText(join(root, 'm2', 'a.jar'), 'x');
    const script = [
      'can() { if "$@" >/dev/null 2>&1; then echo yes; else echo no; fi; }',
      'echo "is root: $(can test "$(id -u)" = 0)"',
      'echo "capabilities: $(grep CapEff /proc/self/status | tr -d "\\t")"',
      'echo "names: $(can getent hosts repo.maven.apache.org)"',
      'echo "internet: $(can bash -c "echo > /dev/tcp/1.1.1.1/443")"',
      'echo "docker socket: $(can test -e /var/run/docker.sock)"',
      `echo "files with the secret: $(find / -name ${secret} 2>/dev/null | wc -l)"`,
      'echo "write root: $(can touch /x)"',
      'echo "write .git: $(can touch /workspace/.git/x)"',
      'echo "change .git/config: $(can sh -c "echo x >> /workspace/.git/config")"',
      'echo "write Maven repository: $(can touch /m2/x)"',
      'echo "write repository: $(can touch /workspace/x)"',
      'echo "write target: $(can touch /workspace/target/x)"',
    ].join('\n');

    const { exitCode, stdout } = await runInSandbox(docker, {
      purpose: 'tests',
      repoPath: join(root, 'repo'),
      localRepository: join(root, 'm2'),
      timeoutSeconds: 60,
      command: ['sh', '-c', script],
    });

    expect(stdout.trim().split('\n')).toEqual([
      'is root: no',
      'capabilities: CapEff:0000000000000000',
      'names: no',
      'internet: no',
      'docker socket: no',
      'files with the secret: 0',
      'write root: no',
      'write .git: no',
      'change .git/config: no',
      'write Maven repository: no',
      'write repository: yes',
      'write target: yes',
    ]);
    expect(exitCode).toBe(0);
  });
});
