import { join } from 'node:path';

import { PermanentError } from '../../domain/errors.ts';
import { isFullCommitId } from '../../domain/policies/commit-id.ts';
import type { TestResult, TestRunner } from '../../domain/ports/test-runner.ts';
import { GitCli } from '../git/git-cli.ts';
import type { CommandRunner } from '../process/process-runner.ts';
import { withTempFolder } from '../process/temp-file.ts';

/** Runs the tests of the folder it is given (MavenTestRunner, DockerMavenTestRunner). */
export interface FolderTestRunner {
  runIn(folder: string): Promise<TestResult>;
}

export interface CheckoutTestRunnerOptions {
  readonly repoPath: string;
}

/**
 * Runs the tests of one commit in a detached worktree made for the run and removed after it. Only what the
 * commit holds takes part: nothing the fixer left beside it, such as a file git ignores, reaches the build.
 */
export class CheckoutTestRunner implements TestRunner {
  readonly #git: GitCli;
  readonly #tests: FolderTestRunner;

  public constructor(
    runner: CommandRunner,
    options: CheckoutTestRunnerOptions,
    tests: FolderTestRunner,
  ) {
    this.#git = new GitCli({ runner, repoPath: options.repoPath });
    this.#tests = tests;
  }

  public async run(commit: string): Promise<TestResult> {
    if (!isFullCommitId(commit)) {
      throw new PermanentError('INVALID_COMMIT', `Not a full commit id: ${JSON.stringify(commit)}`);
    }
    // Forgets the checkouts of a run that a crash cut short, whose folders are gone.
    await this.#git.local(['worktree', 'prune']);
    return withTempFolder(async (folder) => {
      const checkout = join(folder, 'checkout');
      await this.#git.local(['worktree', 'add', '--detach', '--quiet', checkout, commit]);
      try {
        return await this.#tests.runIn(checkout);
      } finally {
        await this.#git.local(['worktree', 'remove', '--force', checkout]);
      }
    });
  }
}
