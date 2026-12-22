import { tmpdir } from 'node:os';

import { z } from 'zod';

import type { WaitAsAsked } from '../../application/rate-limits.ts';
import {
  PermanentError,
  RateLimitedError,
  TransientError,
  type InfrastructureError,
} from '../../domain/errors.ts';
import { askedWaitMs, DEFAULT_WAIT_MS } from '../../domain/policies/rate-limit.ts';
import { parseJson } from '../json/parse-json.ts';
import { refuseInterrupted } from '../process/interrupted.ts';
import { outputExcerpt } from '../process/output-excerpt.ts';
import type { CommandRunner, ProcessResult } from '../process/process-runner.ts';

const TIMEOUT_MS = 60_000;

// gh uses its own stored login. Never add a token here: a child's environment is not a safe place.
const ENVIRONMENT = { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1' };

const NOT_LOGGED_IN_EXIT_CODE = 4;

const RATE_LIMIT = /rate limit|HTTP 429/i;
/** A secondary limit has no reset that GitHub tells, so the default wait applies. */
const SECONDARY_LIMIT = /secondary rate limit/i;
// The limits that the commands of the crew use up.
const LIMITED_RESOURCES = ['core', 'graphql', 'search'];
const limitsSchema = z.object({
  resources: z.record(z.string(), z.object({ remaining: z.number(), reset: z.number() })),
});

const TRANSIENT =
  /HTTP 5\d\d|deadline exceeded|time(?:d )?out|connection (?:refused|reset)|error connecting|no such host|dial tcp|unexpected EOF|network is unreachable/i;
const REJECTED_LOGIN = /HTTP 40[13]\b|bad credentials|gh auth login/i;
const UNKNOWN_PULL_REQUEST = /could not resolve to a PullRequest|no pull requests found/i;

export interface GhCliOptions {
  /** Waits out a rate limit in a shift. Without it, a rate limit is thrown as RateLimitedError. */
  readonly waitAsAsked?: WaitAsAsked | undefined;
  readonly now?: (() => Date) | undefined;
}

/** Runs gh with prompts off. Exit code 1 covers every failure, so only its stderr tells them apart. */
export class GhCli {
  readonly #runner: CommandRunner;
  readonly #waitAsAsked: WaitAsAsked;
  readonly #now: () => Date;

  public constructor(runner: CommandRunner, options: GhCliOptions = {}) {
    this.#runner = runner;
    this.#waitAsAsked = options.waitAsAsked ?? ((call) => call());
    this.#now = options.now ?? (() => new Date());
  }

  /** What the command printed. */
  public async output(args: readonly string[]): Promise<string> {
    const result = await this.attempt(args);
    if (result.exitCode !== 0) {
      throw ghFailure(args, result);
    }
    return result.stdout;
  }

  /**
   * Like `output`, but a failure is a result, for a caller that checks what really happened. A rate limit is
   * neither: GitHub refused the command before it did anything, so it runs again after the wait.
   */
  public attempt(args: readonly string[]): Promise<ProcessResult> {
    return this.#waitAsAsked(async () => {
      const result = await this.#run(args);
      if (result.exitCode !== 0 && RATE_LIMIT.test(result.stderr)) {
        const context = { command: nameOf(args) };
        throw new RateLimitedError('github', await this.#waitMs(result.stderr), { context });
      }
      return result;
    });
  }

  /** Until the last used-up limit resets. Asking for the limits is free, and does not count towards them. */
  async #waitMs(stderr: string): Promise<number> {
    if (SECONDARY_LIMIT.test(stderr)) {
      return DEFAULT_WAIT_MS;
    }
    const answer = await this.#run(['api', 'rate_limit']);
    const limits = parseJson(answer.stdout, limitsSchema);
    if (answer.exitCode !== 0 || !limits.ok) {
      return DEFAULT_WAIT_MS;
    }
    const resets = Object.entries(limits.value.resources)
      .filter(([name, { remaining }]) => LIMITED_RESOURCES.includes(name) && remaining <= 0)
      .map(([, { reset }]) => reset);
    // One second more, since GitHub gives whole seconds.
    const reset = resets.length === 0 ? undefined : String(Math.max(...resets) + 1);
    return askedWaitMs({ retryAfter: undefined, reset }, this.#now()) ?? DEFAULT_WAIT_MS;
  }

  async #run(args: readonly string[]): Promise<ProcessResult> {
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
