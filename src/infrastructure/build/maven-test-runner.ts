import type { TestResult, TestRunner } from '../../domain/ports/test-runner.ts';
import type { CommandRunner, ProcessResult } from '../process/process-runner.ts';

const TIMEOUT_MS = 10 * 60_000;
const ARGS = ['--batch-mode', '--no-transfer-progress', 'test'];
const ERROR_PREFIX = '[ERROR]';

export interface MavenTestRunnerOptions {
  readonly repoPath: string;
}

/**
 * Runs the target's tests with the Maven on PATH, directly on this machine. They execute code the
 * model changed, with every right of this user's account (ARCHITECTURE.md §14).
 */
export class MavenTestRunner implements TestRunner {
  readonly #runner: CommandRunner;
  readonly #repoPath: string;

  public constructor(runner: CommandRunner, options: MavenTestRunnerOptions) {
    this.#runner = runner;
    this.#repoPath = options.repoPath;
  }

  public async run(): Promise<TestResult> {
    const result = await this.#runner.run({
      command: 'mvn',
      args: ARGS,
      cwd: this.#repoPath,
      timeoutMs: TIMEOUT_MS,
    });
    return Object.freeze({ status: statusOf(result), output: errorsFirst(result) });
  }
}

function statusOf(result: ProcessResult): TestResult['status'] {
  if (result.status === 'TIMED_OUT') {
    return 'TIMED_OUT';
  }
  return result.exitCode === 0 ? 'PASSED' : 'FAILED';
}

/**
 * The build output with its error lines repeated at the top: the caller keeps only the start of a
 * long text, and Maven says what went wrong at the end.
 */
function errorsFirst({ stdout, stderr }: ProcessResult): string {
  const output = [stdout, stderr].filter((text) => text !== '').join('\n');
  const errors = output.split(/\r?\n/).filter((line) => line.startsWith(ERROR_PREFIX));
  return errors.length === 0 ? output : `${errors.join('\n')}\n\nFull output:\n${output}`;
}
