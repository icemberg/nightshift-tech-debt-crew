import { PermanentError } from '../../domain/errors.ts';
import type { ProcessResult } from './process-runner.ts';

/**
 * The error for a command that did not run, or not to its end, because the crew is stopping. Permanent,
 * so nothing retries it: the task keeps its status and goes on from there after a restart.
 */
export function interruptedError(command: string): PermanentError {
  return new PermanentError('INTERRUPTED', `${command} was stopped because the crew is stopping`, {
    context: { command },
  });
}

/** A half-done command says nothing about the code, so no adapter may read it as a verdict. */
export function refuseInterrupted(command: string, result: ProcessResult): void {
  if (result.status === 'INTERRUPTED') {
    throw interruptedError(command);
  }
}
