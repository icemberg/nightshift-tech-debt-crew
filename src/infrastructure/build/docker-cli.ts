import { tmpdir } from 'node:os';

import { PermanentError, TransientError } from '../../domain/errors.ts';
import { refuseInterrupted } from '../process/interrupted.ts';
import { outputExcerpt } from '../process/output-excerpt.ts';
import type { CommandRunner, ProcessResult } from '../process/process-runner.ts';

const QUERY_TIMEOUT_MS = 60_000;
const PULL_TIMEOUT_MS = 30 * 60_000;

/** The few docker commands the crew uses, with typed errors. Never runs inside the target repository. */
export class DockerCli {
  readonly #runner: CommandRunner;

  public constructor(runner: CommandRunner) {
    this.#runner = runner;
  }

  /** @throws PermanentError DOCKER_NOT_RUNNING when the Docker server does not answer. */
  public async serverVersion(): Promise<string> {
    const result = await this.#query(['version', '--format', '{{.Server.Version}}']);
    if (result.exitCode !== 0) {
      throw notRunning(result);
    }
    return result.stdout.trim();
  }

  /** @throws PermanentError DOCKER_NOT_RUNNING when Docker cannot tell. */
  public async hasImage(image: string): Promise<boolean> {
    const result = await this.#query(['image', 'inspect', '--format', '{{.Id}}', image]);
    if (result.exitCode === 0) {
      return true;
    }
    if (/no such image/i.test(result.stderr)) {
      return false;
    }
    throw notRunning(result);
  }

  public async pull(image: string): Promise<void> {
    const result = await this.run(['pull', '--quiet', image], PULL_TIMEOUT_MS);
    if (result.exitCode !== 0) {
      const message = `Docker could not download ${image}: ${said(result)}`;
      throw new PermanentError('IMAGE_PULL_FAILED', message);
    }
  }

  /** Stops and removes a container. One that does not exist is fine. */
  public async remove(container: string): Promise<void> {
    // The exit code is not read: a container that is still there makes the next `docker run` fail loudly.
    await this.#query(['rm', '--force', container]);
  }

  public async run(args: readonly string[], timeoutMs: number): Promise<ProcessResult> {
    const result = await this.#runner.run({ command: 'docker', args, cwd: tmpdir(), timeoutMs });
    refuseInterrupted('docker', result);
    return result;
  }

  async #query(args: readonly string[]): Promise<ProcessResult> {
    const result = await this.run(args, QUERY_TIMEOUT_MS);
    if (result.status === 'TIMED_OUT') {
      const seconds = String(QUERY_TIMEOUT_MS / 1000);
      const message = `docker ${args[0] ?? ''} did not finish in ${seconds} s`;
      throw new TransientError('DOCKER_TIMEOUT', message);
    }
    return result;
  }
}

function notRunning(result: ProcessResult): PermanentError {
  const message = `Docker does not answer; start Docker Desktop or the Docker service: ${said(result)}`;
  return new PermanentError('DOCKER_NOT_RUNNING', message);
}

function said({ stdout, stderr }: ProcessResult): string {
  return outputExcerpt(stderr === '' ? stdout : stderr);
}
