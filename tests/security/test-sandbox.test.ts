import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { DockerCli } from '../../src/infrastructure/build/docker-cli.ts';
import { DockerMavenTestRunner } from '../../src/infrastructure/build/docker-maven-test-runner.ts';
import { runInSandbox, SANDBOX_IMAGE } from '../../src/infrastructure/build/docker-sandbox.ts';
import { withDockerDesktop } from '../../src/infrastructure/process/docker-desktop.ts';
import { ProcessRunner } from '../../src/infrastructure/process/process-runner.ts';
import { fileExists, writeText } from '../support/harness-fs.ts';
import { ScriptedRunner } from '../support/scripted-runner.ts';
import { TempFolders } from '../support/temp-folders.ts';

// The target's tests run code the model changed. Assume that code is hostile.

describe('the container for the tests of the target', () => {
  it('gets no network, and nothing of this machine but the checkout, the Maven repository and a folder for its reports', async () => {
    const runner = new ScriptedRunner({}, {});
    const options = { repoPath: resolve('/repo'), localRepository: resolve('/m2-host') };

    await new DockerMavenTestRunner(runner, options).runIn(resolve('/checkout'));

    const args = runner.requests[1]?.args ?? [];
    const valuesOf = (flag: string) => args.filter((_arg, index) => args[index - 1] === flag);
    expect(valuesOf('--network')).toEqual(['none']);
    expect(valuesOf('--mount').map((mount) => /source=(.*),target=.*$/.exec(mount)?.[0])).toEqual([
      `source=${resolve('/checkout')},target=/workspace`,
      `source=${join(resolve('/checkout'), '.git')},target=/workspace/.git,readonly`,
      `source=${resolve('/m2-host')},target=/m2,readonly`,
      expect.stringMatching(
        /^source=.*nightshift-[^,]*,target=\/workspace\/target\/surefire-reports$/,
      ),
    ]);
    expect(args.join(' ')).not.toContain(resolve('/repo'));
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
    writeText(join(root, 'reports', '.keep'), '');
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
      'echo "write reports: $(can touch /workspace/target/surefire-reports/TEST-x.xml)"',
    ].join('\n');

    const { exitCode, stdout } = await runInSandbox(docker, {
      purpose: 'tests',
      repoPath: join(root, 'repo'),
      workTree: join(root, 'repo'),
      reportsFolder: join(root, 'reports'),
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
      'write reports: yes',
    ]);
    expect(exitCode).toBe(0);
    // The reports reach this machine through their own mount, inside the build output kept in memory.
    expect(fileExists(join(root, 'reports', 'TEST-x.xml'))).toBe(true);
    expect(fileExists(join(root, 'repo', 'target', 'x'))).toBe(false);
  });
});
