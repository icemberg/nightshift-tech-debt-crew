import { tmpdir } from 'node:os';

import { PermanentError, TransientError, type InfrastructureError } from '../../domain/errors.ts';
import { refuseInterrupted } from '../process/interrupted.ts';
import { outputExcerpt } from '../process/output-excerpt.ts';
import type { CommandRunner, ProcessResult } from '../process/process-runner.ts';

const TIMEOUT_MS = 60_000;

// gh uses its own stored login. Never add a token here: a child's environment is not a safe place.
const ENVIRONMENT = { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1' };

const NOT_LOGGED_IN_EXIT_CODE = 4;

const TRANSIENT =
  /rate limit|HTTP 429|HTTP 5\d\d|deadline exceeded|time(?:d )?out|connection (?:refused|reset)|error connecting|no such host|dial tcp|unexpected EOF|network is unreachable/i;
const REJECTED_LOGIN = /HTTP 40[13]\b|bad credentials|gh auth login/i;
const UNKNOWN_PULL_REQUEST = /could not resolve to a PullRequest|no pull requests found/i;

/** Runs gh with prompts off. Exit code 1 covers every failure, so only its stderr tells them apart. */
export class GhCli {
  readonly #runner: CommandRunner;

  public constructor(runner: CommandRunner) {
    this.#runner = runner;
  }

  /** What the command printed. */
  public async output(args: readonly string[]): Promise<string> {
    const result = await this.attempt(args);
    if (result.exitCode !== 0) {
      throw ghFailure(args, result);
    }
    return result.stdout;
  }

  /** Like `output`, but a failure is a result, for a caller that checks what really happened. */
  public async attempt(args: readonly string[]): Promise<ProcessResult> {
    const result = await this.#runner.run({
      command: 'gh',
      args,
      // Every call names its repository, so gh has no need to run inside the target repository.
      cwd: tmpdir(),
      timeoutMs: TIMEOUT_MS,
      env: ENVIRONMENT,
    });
    refuseInterrupted(nameOf(args), result);
    if (result.status === 'TIMED_OUT') {
      const seconds = String(TIMEOUT_MS / 1000);
      throw new TransientError('GH_TIMEOUT', `${nameOf(args)} did not finish in ${seconds} s`);
    }
    return result;
  }
}

/** The typed error for a gh call that failed. */
export function ghFailure(args: readonly string[], result: ProcessResult): InfrastructureError {
  const { exitCode, stderr } = result;
  const message = `${nameOf(args)} failed (exit ${String(exitCode)}): ${outputExcerpt(stderr)}`;
  if (exitCode === NOT_LOGGED_IN_EXIT_CODE) {
    return new PermanentError('GH_AUTH', message);
  }
  // Before the login check: GitHub also answers a rate limit with HTTP 403.
  if (TRANSIENT.test(stderr)) {
    return new TransientError('GH_UNAVAILABLE', message);
  }
  if (REJECTED_LOGIN.test(stderr)) {
    return new PermanentError('GH_AUTH', message);
  }
  const code = UNKNOWN_PULL_REQUEST.test(stderr) ? 'PR_NOT_FOUND' : 'GH_FAILED';
  return new PermanentError(code, message);
}

function nameOf(args: readonly string[]): string {
  return ['gh', ...args.slice(0, 2)].join(' ');
}
