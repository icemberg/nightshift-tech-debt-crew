import { tmpdir } from 'node:os';

import { PermanentError, TransientError } from '../../domain/errors.ts';
import { GhCli, ghFailure } from '../github/gh-cli.ts';
import { refuseInterrupted } from '../process/interrupted.ts';
import { outputExcerpt } from '../process/output-excerpt.ts';
import type { CommandRunner } from '../process/process-runner.ts';
import type { SetupCheck } from './setup-check.ts';

const TIMEOUT_MS = 60_000;

/**
 * The tool is on PATH and can tell its version. `extraArgs` are arguments the crew always gives it, so
 * one it cannot take shows up here.
 */
export function toolCheck(
  runner: CommandRunner,
  tool: string,
  extraArgs: readonly string[] = [],
): SetupCheck {
  return {
    name: tool,
    run: async () => {
      const args = [...extraArgs, '--version'];
      const result = await runner.run({
        command: tool,
        args,
        cwd: tmpdir(),
        timeoutMs: TIMEOUT_MS,
      });
      refuseInterrupted(tool, result);
      if (result.status === 'TIMED_OUT') {
        const seconds = String(TIMEOUT_MS / 1000);
        const message = `${tool} --version did not finish in ${seconds} s`;
        throw new TransientError('TOOL_TIMEOUT', message);
      }
      if (result.exitCode !== 0) {
        const said = outputExcerpt(result.stderr === '' ? result.stdout : result.stderr);
        const message = `${tool} --version failed (exit ${String(result.exitCode)}): ${said}`;
        throw new PermanentError('TOOL_FAILED', message);
      }
      return result.stdout.trim().split(/\r?\n/)[0] ?? '';
    },
  };
}

/** gh is on PATH and its own stored login for github.com works. */
export function ghLoginCheck(runner: CommandRunner): SetupCheck {
  const gh = new GhCli(runner);
  return {
    name: 'gh',
    run: async () => {
      const args = ['auth', 'status', '--hostname', 'github.com'];
      const result = await gh.attempt(args);
      if (result.exitCode === 0) {
        return 'logged in to github.com';
      }
      const failure = ghFailure(args, result);
      if (failure instanceof TransientError) {
        throw failure;
      }
      const message = 'gh has no working login for github.com; run: gh auth login';
      throw new PermanentError('GH_AUTH', message, { cause: failure });
    },
  };
}
