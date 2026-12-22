import { join } from 'node:path';

import { environmentValue } from './child-environment.ts';
import type { CommandRunner, ProcessResult } from './process-runner.ts';

const TIMEOUT_MS = 60_000;

/** A program of Windows by its full path, never one of the same name on PATH. */
export function windowsTool(...path: readonly string[]): string {
  return join(environmentValue(process.env, 'SYSTEMROOT') ?? 'C:\\Windows', 'System32', ...path);
}

/** Runs a fixed script. Never build one from text of the outside. */
export function runPowerShell(runner: CommandRunner, script: string): Promise<ProcessResult> {
  const utf8 = '[Console]::OutputEncoding = [Text.Encoding]::UTF8';
  return runner.run({
    command: windowsTool('WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: ['-NoProfile', '-NonInteractive', '-Command', `${utf8}; ${script}`],
    cwd: windowsTool(),
    timeoutMs: TIMEOUT_MS,
  });
}
