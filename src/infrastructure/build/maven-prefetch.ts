import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { PermanentError } from '../../domain/errors.ts';
import { GitCli } from '../git/git-cli.ts';
import { outputExcerpt } from '../process/output-excerpt.ts';
import type { CommandRunner } from '../process/process-runner.ts';
import { withTempFolder } from '../process/temp-file.ts';
import { DockerCli } from './docker-cli.ts';
import { LOCAL_REPOSITORY_ARG, runInSandbox, SANDBOX_IMAGE } from './docker-sandbox.ts';
import { firstError, MAVEN_ARGS } from './maven-output.ts';

const TIMEOUT_SECONDS = 30 * 60;

export interface MavenPrefetchOptions {
  readonly repoPath: string;
  readonly defaultBranch: string;
  /** MAVEN_REPO_LOCAL: made when it does not exist. */
  readonly localRepository: string;
}

/**
 * Fetches what the sandbox needs offline: the pinned image, and every file Maven uses in a test run. It runs
 * the tests themselves, because `dependency:go-offline` misses what surefire picks while it runs. This is the
 * only container with network, so it gets a fresh clone of the default branch, never the working copy, which
 * may hold code the model changed.
 */
export class MavenPrefetch {
  readonly #runner: CommandRunner;
  readonly #docker: DockerCli;
  readonly #options: MavenPrefetchOptions;

  public constructor(runner: CommandRunner, options: MavenPrefetchOptions) {
    this.#runner = runner;
    this.#docker = new DockerCli(runner);
    this.#options = options;
  }

  public async run(): Promise<void> {
    if (!(await this.#docker.hasImage(SANDBOX_IMAGE))) {
      await this.#docker.pull(SANDBOX_IMAGE);
    }
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path comes from our own config
    await mkdir(this.#options.localRepository, { recursive: true });
    await withTempFolder(async (folder) => {
      await this.#fill(await this.#clone(folder));
    });
  }

  async #clone(folder: string): Promise<string> {
    const { repoPath, defaultBranch } = this.#options;
    const clone = join(folder, 'target');
    // Without --no-local, git ignores the depth for a repository on this machine.
    const flags = ['--quiet', '--no-local', '--depth', '1', '--branch', defaultBranch];
    const git = new GitCli({ runner: this.#runner, repoPath: folder });
    await git.local(['clone', ...flags, '--', repoPath, clone]);
    return clone;
  }

  async #fill(clone: string): Promise<void> {
    const result = await runInSandbox(this.#docker, {
      purpose: 'prefetch',
      repoPath: this.#options.repoPath,
      workTree: clone,
      localRepository: this.#options.localRepository,
      timeoutSeconds: TIMEOUT_SECONDS,
      command: ['mvn', ...MAVEN_ARGS, LOCAL_REPOSITORY_ARG, 'test'],
    });
    if (result.exitCode !== 0) {
      const how = result.exitCode === null ? 'it did not end' : `exit ${String(result.exitCode)}`;
      const message = `The online test run of the default branch failed (${how}): ${outputExcerpt(firstError(result))}`;
      throw new PermanentError('PREFETCH_FAILED', message);
    }
  }
}
