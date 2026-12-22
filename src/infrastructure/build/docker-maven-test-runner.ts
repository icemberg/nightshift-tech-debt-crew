import { PermanentError } from '../../domain/errors.ts';
import type { TestResult } from '../../domain/ports/test-runner.ts';
import { outputExcerpt } from '../process/output-excerpt.ts';
import type { CommandRunner, ProcessResult } from '../process/process-runner.ts';
import { withTempFolder } from '../process/temp-file.ts';
import type { FolderTestRunner } from './checkout-test-runner.ts';
import { DockerCli } from './docker-cli.ts';
import { LOCAL_REPOSITORY_ARG, runInSandbox, TIME_LIMIT_EXIT_CODE } from './docker-sandbox.ts';
import { errorsFirst, firstError, MAVEN_ARGS } from './maven-output.ts';
import { readSurefireCounts } from './surefire-reports.ts';

const TIMEOUT_SECONDS = 10 * 60;
const MISSING_OFFLINE = /^\[ERROR\].*in offline mode and the artifact/m;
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
      const counts = await readSurefireCounts(reportsFolder);
      // Once tests ran, the words can be their own output, and their code comes from a model.
      if (status === 'FAILED' && counts.tests === 0 && MISSING_OFFLINE.test(output)) {
        const message = `${HOW_TO_FETCH}. Maven said: ${outputExcerpt(firstError(result))}`;
        throw new PermanentError('MAVEN_OFFLINE_INCOMPLETE', message);
      }
      return Object.freeze({ status, output, counts });
    });
  }
}

function statusOf({ status, exitCode }: ProcessResult): TestResult['status'] {
  if (status === 'TIMED_OUT' || exitCode === TIME_LIMIT_EXIT_CODE) {
    return 'TIMED_OUT';
  }
  return exitCode === 0 ? 'PASSED' : 'FAILED';
}
