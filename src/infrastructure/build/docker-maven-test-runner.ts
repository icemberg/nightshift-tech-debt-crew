import type { TestResult } from '../../domain/ports/test-runner.ts';
import type { CommandRunner, ProcessResult } from '../process/process-runner.ts';
import { withTempFolder } from '../process/temp-file.ts';
import type { FolderTestRunner } from './checkout-test-runner.ts';
import { DockerCli } from './docker-cli.ts';
import { LOCAL_REPOSITORY_ARG, runInSandbox, TIME_LIMIT_EXIT_CODE } from './docker-sandbox.ts';
import { errorsFirst, MAVEN_ARGS } from './maven-output.ts';
import { readSurefireCounts } from './surefire-reports.ts';

const TIMEOUT_SECONDS = 10 * 60;
const MISSING_OFFLINE = 'in offline mode and the artifact';
const HOW_TO_FETCH =
  'Maven needs files it does not have, and the sandbox is offline. Run: npm start -- prefetch';

export interface DockerMavenTestRunnerOptions {
  /** The target repository: one container name per target, so a leftover is found again. */
  readonly repoPath: string;
  /** MAVEN_REPO_LOCAL, filled by `prefetch`. The container can only read it. */
  readonly localRepository: string;
}

/**
 * Runs the target's tests in a container without network, so that code the model changed cannot reach this
 * machine or the internet (ARCHITECTURE.md §14). When Docker itself fails, that is an error, not a verdict.
 * Surefire writes its reports to a folder of this run, outside the container's build output.
 */
export class DockerMavenTestRunner implements FolderTestRunner {
  readonly #docker: DockerCli;
  readonly #options: DockerMavenTestRunnerOptions;

  public constructor(runner: CommandRunner, options: DockerMavenTestRunnerOptions) {
    this.#docker = new DockerCli(runner);
    this.#options = options;
  }

  public runIn(folder: string): Promise<TestResult> {
    return withTempFolder(async (reportsFolder) => {
      const result = await runInSandbox(this.#docker, {
        ...this.#options,
        purpose: 'tests',
        workTree: folder,
        reportsFolder,
        timeoutSeconds: TIMEOUT_SECONDS,
        command: ['mvn', '-o', ...MAVEN_ARGS, LOCAL_REPOSITORY_ARG, 'test'],
      });
      const status = statusOf(result);
      const output = errorsFirst(result);
      const isIncomplete = status === 'FAILED' && output.includes(MISSING_OFFLINE);
      return Object.freeze({
        status,
        output: isIncomplete ? `${HOW_TO_FETCH}\n\n${output}` : output,
        counts: await readSurefireCounts(reportsFolder),
      });
    });
  }
}

function statusOf({ status, exitCode }: ProcessResult): TestResult['status'] {
  if (status === 'TIMED_OUT' || exitCode === TIME_LIMIT_EXIT_CODE) {
    return 'TIMED_OUT';
  }
  return exitCode === 0 ? 'PASSED' : 'FAILED';
}
