import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import type { Readable } from 'node:stream';

import { PermanentError } from '../../domain/errors.ts';
import { childEnvironment, environmentValue, type Environment } from './child-environment.ts';
import { resolveExecutable } from './executable.ts';
import { OutputTail } from './output-tail.ts';
import { killProcessTree } from './process-tree.ts';
import { batchLauncherArgs, isBatchLauncher } from './windows-launcher.ts';

export interface ProcessRequest {
  /** A program name to find on PATH, or an absolute path. */
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly timeoutMs: number;
  /** Variables to add to the allow-listed ones. The child can read them, so never a secret. */
  readonly env?: Environment | undefined;
}

export interface ProcessResult {
  readonly status: 'EXITED' | 'TIMED_OUT';
  /** Null when the process was killed, by the timeout or by a signal. */
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  /** True when stdout or stderr was longer than the limit, so only its end is here. */
  readonly truncated: boolean;
}

/** What an adapter needs from ProcessRunner. */
export interface CommandRunner {
  run(request: ProcessRequest): Promise<ProcessResult>;
}

export interface ProcessRunnerOptions {
  /** The parent environment; childEnvironment decides what a child gets of it. */
  readonly env: Environment;
  /** Most bytes kept of each output stream. */
  readonly maxOutputBytes?: number | undefined;
}

type Child = ChildProcessByStdio<null, Readable, Readable>;

interface Invocation {
  readonly file: string;
  readonly args: readonly string[];
  readonly env: Record<string, string>;
  /** True when `args` are already quoted for cmd.exe. */
  readonly verbatim: boolean;
}

const DEFAULT_MAX_OUTPUT_BYTES = 10 * 1024 * 1024;

/** How long to wait for output to close after the exit, and for the exit after a kill. */
const GRACE_MS = 2_000;

/**
 * Runs command line tools for the adapters: an argument array (never a shell string), a fixed working
 * folder, an allow-listed environment, no stdin and a timeout that kills the whole process tree.
 *
 * A non-zero exit and a timeout are results, since each adapter reads them differently. It throws
 * PermanentError when the program is missing (BINARY_NOT_FOUND), cannot start
 * (PROCESS_START_FAILED), cannot be killed (PROCESS_KILL_FAILED), or needs cmd.exe and has an
 * argument that is not safe there (UNSAFE_ARGUMENT, COMMAND_TOO_LONG).
 */
export class ProcessRunner implements CommandRunner {
  readonly #env: Environment;
  readonly #maxOutputBytes: number;

  public constructor(options: ProcessRunnerOptions) {
    this.#env = options.env;
    this.#maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  }

  public async run(request: ProcessRequest): Promise<ProcessResult> {
    const child = await start(request, await this.#invocationFor(request));
    const stdout = new OutputTail(this.#maxOutputBytes);
    const stderr = new OutputTail(this.#maxOutputBytes);
    child.stdout.on('data', (chunk: Buffer) => {
      stdout.add(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr.add(chunk);
    });
    const { status, exitCode } = await this.#waitFor(child, request);
    return Object.freeze({
      status,
      exitCode,
      stdout: stdout.text(),
      stderr: stderr.text(),
      truncated: stdout.truncated || stderr.truncated,
    });
  }

  async #invocationFor(request: ProcessRequest): Promise<Invocation> {
    const env = childEnvironment(this.#env, request.env ?? {});
    const searchPath = environmentValue(env, 'PATH') ?? '';
    const file = await resolveExecutable(request.command, searchPath);
    if (!isBatchLauncher(file)) {
      return { file, args: request.args, env, verbatim: false };
    }
    return {
      file: this.#systemTool('cmd.exe'),
      args: batchLauncherArgs(file, request.args),
      // Stops cmd.exe from looking in the working folder for the programs the launcher calls.
      env: { ...env, NoDefaultCurrentDirectoryInExePath: '1' },
      verbatim: true,
    };
  }

  async #waitFor(
    child: Child,
    request: ProcessRequest,
  ): Promise<Pick<ProcessResult, 'status' | 'exitCode'>> {
    const exited = new Promise<number | null>((resolve) => child.once('exit', resolve));
    const closed = new Promise((resolve) => child.once('close', resolve));
    const inTime = await settlesWithin(exited, request.timeoutMs);
    if (!inTime) {
      await this.#kill(child, exited, request.command);
    }
    // A process the program left behind can hold its output open for as long as it lives.
    if (!(await settlesWithin(closed, GRACE_MS))) {
      abandonOutput(child);
    }
    return inTime
      ? { status: 'EXITED', exitCode: await exited }
      : { status: 'TIMED_OUT', exitCode: null };
  }

  async #kill(child: Child, exited: Promise<unknown>, command: string): Promise<void> {
    if (child.pid !== undefined) {
      await killProcessTree(child.pid, this.#systemTool('taskkill.exe'));
    }
    if (!(await settlesWithin(exited, GRACE_MS))) {
      abandonOutput(child);
      throw new PermanentError('PROCESS_KILL_FAILED', `${command} timed out and did not stop`, {
        context: { command, pid: child.pid },
      });
    }
  }

  #systemTool(name: string): string {
    return join(environmentValue(this.#env, 'SYSTEMROOT') ?? 'C:\\Windows', 'System32', name);
  }
}

async function start(request: ProcessRequest, invocation: Invocation): Promise<Child> {
  try {
    const child = spawn(invocation.file, [...invocation.args], {
      cwd: request.cwd,
      env: invocation.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
      windowsVerbatimArguments: invocation.verbatim,
      // Makes the child lead its own process group, so a timeout can kill everything it started.
      detached: process.platform !== 'win32',
    });
    await once(child, 'spawn');
    return child;
  } catch (error) {
    throw new PermanentError(
      'PROCESS_START_FAILED',
      `Could not start ${request.command}; check that its working folder exists`,
      { cause: error, context: { command: request.command, cwd: request.cwd } },
    );
  }
}

function abandonOutput(child: Child): void {
  child.stdout.destroy();
  child.stderr.destroy();
  child.unref();
}

/** True when the promise settles within `ms` of real time (a child process ignores the Clock). */
async function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<false>((resolve) => {
    timer = setTimeout(() => {
      resolve(false);
    }, ms);
  });
  try {
    return await Promise.race([promise.then(() => true), expired]);
  } finally {
    clearTimeout(timer);
  }
}
