import { join, resolve } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { SANDBOX_IMAGE } from '../../../src/infrastructure/build/docker-sandbox.ts';
import { MavenPrefetch } from '../../../src/infrastructure/build/maven-prefetch.ts';
import {
  ProcessRunner,
  type ProcessRequest,
  type ProcessResult,
} from '../../../src/infrastructure/process/process-runner.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { fileExists, readText } from '../../support/harness-fs.ts';
import { ScriptedRunner } from '../../support/scripted-runner.ts';
import { TempFolders } from '../../support/temp-folders.ts';
import { TempGitRepo } from '../../support/temp-git-repo.ts';
import { APP, APP_SOURCE } from '../../support/use-case-world.ts';

const REPO = resolve('/repo');
const NO_IMAGE = { exitCode: 1, stderr: 'Error response from daemon: No such image: maven' };

/** The folder on this machine that a container sees at `target`. */
function mountedAt(target: string, { args }: ProcessRequest): string | undefined {
  const mount = args.find(
    (arg) => arg.includes(`,target=${target}`) && arg.startsWith('type=bind'),
  );
  return mount === undefined ? undefined : /source=([^,"]+)/.exec(mount)?.[1];
}

describe('MavenPrefetch', { timeout: 60_000 }, () => {
  const folders = new TempFolders();
  let repo: TempGitRepo | undefined;

  afterEach(() => {
    folders.removeAll();
    repo?.cleanup();
    repo = undefined;
  });

  const optionsFor = (repoPath: string) => ({
    repoPath,
    defaultBranch: 'main',
    localRepository: join(folders.create('m2'), 'new'),
  });

  it('fills the Maven repository with a test run of a clone, with network', async () => {
    const options = optionsFor(REPO);
    const runner = new ScriptedRunner({}, {}, {}, {});

    await new MavenPrefetch(runner, options).run();

    const [image, clone, , run] = runner.requests;
    expect(image?.args.slice(0, 2)).toEqual(['image', 'inspect']);
    expect(clone?.command).toBe('git');
    expect(clone?.args.slice(clone.args.indexOf('clone'), -1)).toEqual([
      ...['clone', '--quiet', '--no-local', '--depth', '1', '--branch', 'main', '--', REPO],
    ]);
    expect(run?.args.join(' ')).toContain('--network bridge --read-only --cap-drop ALL');
    expect(run?.args).toContain(`type=bind,source=${options.localRepository},target=/m2`);
    expect(mountedAt('/workspace', run!)).toBe(clone?.args.at(-1));
    expect(run?.args.slice(run.args.indexOf('mvn'))).toEqual([
      ...['mvn', '--batch-mode', '--no-transfer-progress', '-Dmaven.repo.local=/m2', 'test'],
    ]);
    expect(fileExists(options.localRepository)).toBe(true);
    expect(fileExists(clone?.cwd ?? '')).toBe(false);
  });

  it('downloads the pinned image only when it is missing', async () => {
    const runner = new ScriptedRunner(NO_IMAGE, {}, {}, {}, {});

    await new MavenPrefetch(runner, optionsFor(REPO)).run();

    expect(runner.requests[1]?.args).toEqual(['pull', '--quiet', SANDBOX_IMAGE]);
  });

  it('gives network to the default branch, never to what the crew has checked out', async () => {
    repo = await TempGitRepo.create({ files: { [APP]: APP_SOURCE } });
    await repo.git(['checkout', '--quiet', '-b', 'nightshift/AX-1']);
    repo.writeFile(APP, 'changed by the model');
    await repo.git(['commit', '--quiet', '--all', '--message', 'fix']);
    const git = new ProcessRunner({ env: repo.env });
    const seen: string[] = [];
    const runner = {
      run: (request: ProcessRequest): Promise<ProcessResult> => {
        if (request.command === 'git') {
          return git.run(request);
        }
        const source = mountedAt('/workspace', request);
        seen.push(...(source === undefined ? [] : [readText(join(source, APP))]));
        const output = { stdout: '', stderr: '', truncated: false };
        return Promise.resolve({ status: 'EXITED', exitCode: 0, ...output });
      },
    };

    await new MavenPrefetch(runner, optionsFor(repo.workDir)).run();

    expect(seen).toEqual([APP_SOURCE]);
  });

  it.each<[string, string, ConstructorParameters<typeof ScriptedRunner>]>([
    ['Docker is stopped', 'DOCKER_NOT_RUNNING', [{ exitCode: 1, stderr: 'error during connect' }]],
    ['the download fails', 'IMAGE_PULL_FAILED', [NO_IMAGE, { exitCode: 1, stderr: 'no route' }]],
    ['the target cannot be cloned', 'GIT_FAILED', [{}, { exitCode: 128, stderr: 'no branch' }]],
    ['Maven fails', 'PREFETCH_FAILED', [{}, {}, {}, { exitCode: 1, stdout: 'BUILD FAILURE' }]],
    ['Maven takes too long', 'PREFETCH_FAILED', [{}, {}, {}, { exitCode: 124 }]],
    ['Docker cannot run it', 'DOCKER_FAILED', [{}, {}, {}, { exitCode: 125, stderr: 'no' }, {}]],
  ])('fails when %s', async (_what, code, results) => {
    const prefetch = new MavenPrefetch(new ScriptedRunner(...results), optionsFor(REPO));

    expect(await rejectionOf(prefetch.run())).toMatchObject({ code });
  });
});
