import type { TestResult, TestRunner } from '../../domain/ports/test-runner.ts';
import { refuseInterrupted } from '../process/interrupted.ts';
import type { CommandRunner, ProcessResult } from '../process/process-runner.ts';
import { errorsFirst, MAVEN_ARGS } from './maven-output.ts';

const TIMEOUT_MS = 10 * 60_000;

export interface MavenTestRunnerOptions {
  readonly repoPath: string;
  /** MAVEN_REPO_LOCAL: where Maven keeps its downloads. Maven's own setting when missing. */
  readonly localRepository?: string | undefined;
}

export function localRepositoryArgs(localRepository: string | undefined): readonly string[] {
  return localRepository === undefined ? [] : [`-Dmaven.repo.local=${localRepository}`];
}

/**
 * Runs the target's tests with the Maven on PATH, directly on this machine (TEST_SANDBOX=local). They execute code the
 * model changed, with every right of this user's account (ARCHITECTURE.md §14).
 */
export class MavenTestRunner implements TestRunner {
  readonly #runner: CommandRunner;
  readonly #options: MavenTestRunnerOptions;

  public constructor(runner: CommandRunner, options: MavenTestRunnerOptions) {
    this.#runner = runner;
    this.#options = options;
  }

  public async run(): Promise<TestResult> {
    const result = await this.#runner.run({
      command: 'mvn',
      args: [...MAVEN_ARGS, ...localRepositoryArgs(this.#options.localRepository), 'test'],
      cwd: this.#options.repoPath,
      timeoutMs: TIMEOUT_MS,
    });
    refuseInterrupted('mvn', result);
    return Object.freeze({ status: statusOf(result), output: errorsFirst(result) });
  }
}

function statusOf(result: ProcessResult): TestResult['status'] {
  if (result.status === 'TIMED_OUT') {
    return 'TIMED_OUT';
  }
  return result.exitCode === 0 ? 'PASSED' : 'FAILED';
}
