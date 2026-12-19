import { PermanentError, TransientError, type InfrastructureError } from '../../domain/errors.ts';
import { outputExcerpt } from '../process/output-excerpt.ts';
import { refuseInterrupted } from '../process/interrupted.ts';
import type { CommandRunner, ProcessResult } from '../process/process-runner.ts';

const LOCAL_TIMEOUT_MS = 60_000;
const REMOTE_TIMEOUT_MS = 120_000;

// `-c` beats every config file, so nothing the fixer writes to .git/config turns these back on.
const SAFE_CONFIG: readonly string[] = [
  'core.hooksPath=/dev/null',
  'core.fsmonitor=false',
  'core.sparseCheckout=false',
  'core.safecrlf=false',
  'core.askPass=',
  'submodule.recurse=false',
  'gc.auto=0',
  'maintenance.auto=false',
].flatMap((setting) => ['-c', setting]);

const ENVIRONMENT = {
  // No password prompt can hang the night.
  GIT_TERMINAL_PROMPT: '0',
  GCM_INTERACTIVE: 'never',
  // Messages in English, so they can be told apart.
  LC_ALL: 'C',
  // Without this, a `git replace` made by the fixer could show one content and push another.
  GIT_NO_REPLACE_OBJECTS: '1',
};

// Remote failures that a retry cannot fix. Any other one (network, server) may pass later.
const REMOTE_REFUSALS: readonly { readonly code: string; readonly pattern: RegExp }[] = [
  { code: 'REMOTE_BRANCH_MOVED', pattern: /\[rejected\]|stale info/i },
  { code: 'GIT_PUSH_REJECTED', pattern: /\[remote rejected\]/i },
  {
    code: 'GIT_AUTH',
    pattern:
      /authentication failed|could not read (?:username|password)|permission denied|access denied|returned error: 40[13]\b/i,
  },
  {
    code: 'GIT_REMOTE_NOT_FOUND',
    pattern:
      /couldn't find remote ref|does not appear to be a git repository|\brepository\b.*\bnot found/i,
  },
];

export interface GitCliOptions {
  readonly runner: CommandRunner;
  readonly repoPath: string;
}

/**
 * Runs git in the target repository with hooks, automatic maintenance and prompts off, and turns its
 * failures into typed errors whose messages hold no credentials.
 */
export class GitCli {
  readonly #runner: CommandRunner;
  readonly #repoPath: string;

  public constructor(options: GitCliOptions) {
    this.#runner = options.runner;
    this.#repoPath = options.repoPath;
  }

  /** The output of a command that works on the local repository only. */
  public async local(args: readonly string[]): Promise<string> {
    const result = await this.#run(args, LOCAL_TIMEOUT_MS);
    if (result.exitCode !== 0) {
      throw failureOf(args, result, 'GIT_FAILED');
    }
    return completeOutput(args, result);
  }

  /** Like `local`, for a command that answers "no" with exit code 1: then it gives undefined. */
  public async query(args: readonly string[]): Promise<string | undefined> {
    const result = await this.#run(args, LOCAL_TIMEOUT_MS);
    if (result.exitCode === 1) {
      return undefined;
    }
    if (result.exitCode !== 0) {
      throw failureOf(args, result, 'GIT_FAILED');
    }
    return completeOutput(args, result);
  }

  /** The output of a command that talks to the remote. */
  public async remote(args: readonly string[]): Promise<string> {
    const result = await this.#run(args, REMOTE_TIMEOUT_MS);
    if (result.exitCode !== 0) {
      throw remoteFailureOf(args, result);
    }
    return completeOutput(args, result);
  }

  async #run(args: readonly string[], timeoutMs: number): Promise<ProcessResult> {
    const result = await this.#runner.run({
      command: 'git',
      args: [...SAFE_CONFIG, ...args],
      cwd: this.#repoPath,
      timeoutMs,
      env: ENVIRONMENT,
    });
    refuseInterrupted(nameOf(args), result);
    if (result.status === 'TIMED_OUT') {
      const seconds = String(timeoutMs / 1000);
      throw new TransientError('GIT_TIMEOUT', `${nameOf(args)} did not finish in ${seconds} s`);
    }
    return result;
  }
}

function remoteFailureOf(args: readonly string[], result: ProcessResult): InfrastructureError {
  const output = `${result.stdout}\n${result.stderr}`;
  const refusal = REMOTE_REFUSALS.find(({ pattern }) => pattern.test(output));
  return refusal === undefined
    ? new TransientError('GIT_REMOTE_FAILED', describe(args, result))
    : failureOf(args, result, refusal.code);
}

function failureOf(args: readonly string[], result: ProcessResult, code: string): PermanentError {
  return new PermanentError(code, describe(args, result));
}

function describe(args: readonly string[], result: ProcessResult): string {
  const output = outputExcerpt(result.stderr === '' ? result.stdout : result.stderr);
  return `${nameOf(args)} failed (exit ${String(result.exitCode)}): ${output}`;
}

function completeOutput(args: readonly string[], result: ProcessResult): string {
  if (result.truncated) {
    throw new PermanentError('GIT_OUTPUT_TOO_LARGE', `${nameOf(args)} printed too much to read`);
  }
  return result.stdout;
}

function nameOf(args: readonly string[]): string {
  return `git ${args[0] ?? ''}`;
}
