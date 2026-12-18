import { TransientError } from '../domain/errors.ts';
import type { Clock } from '../domain/ports/clock.ts';
import type { RunLog } from '../domain/ports/run-log.ts';

/** Tries per step, the first included (ARCHITECTURE.md §20). */
export const MAX_TRIES = 3;
export const BASE_DELAY_MS = 2_000;
export const MAX_DELAY_MS = 30_000;

/** What retrying needs: the clock to wait on, a random source for jitter and the log. */
export interface RetryContext {
  readonly clock: Clock;
  /** Returns a number in [0, 1), like Math.random; injected so tests are deterministic. */
  readonly random: () => number;
  readonly runLog: RunLog;
}

export interface RetryStep {
  /** A stable name for the log, e.g. `workspace.publish`. */
  readonly name: string;
  readonly taskKey?: string | undefined;
  /** Runs before each new try, after the wait: e.g. resetting a half-done fix. */
  readonly beforeRetry?: (() => Promise<void>) | undefined;
}

/**
 * The wait before try `failedTries + 1`: full jitter, a random time up to
 * min(MAX_DELAY_MS, BASE_DELAY_MS * 2^(failedTries - 1)).
 */
export function backoffMs(failedTries: number, random: () => number): number {
  const ceiling = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** (failedTries - 1));
  return Math.floor(random() * ceiling);
}

/**
 * Runs `work`, retrying a TransientError up to MAX_TRIES tries in all with exponential backoff and
 * jitter, waiting through the clock. Any other error, and the last TransientError, is thrown on.
 */
export async function retryTransient<T>(
  context: RetryContext,
  step: RetryStep,
  work: () => Promise<T>,
): Promise<T> {
  for (let tries = 1; ; tries += 1) {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof TransientError) || tries >= MAX_TRIES) {
        throw error;
      }
      await waitBeforeRetry(context, step, error, tries);
    }
  }
}

async function waitBeforeRetry(
  context: RetryContext,
  step: RetryStep,
  error: TransientError,
  failedTries: number,
): Promise<void> {
  const delayMs = backoffMs(failedTries, context.random);
  await context.runLog.append({
    level: 'warn',
    event: 'retry.scheduled',
    taskKey: step.taskKey,
    data: { step: step.name, code: error.code, nextTry: failedTries + 1, delayMs },
  });
  await context.clock.wait(delayMs);
  await step.beforeRetry?.();
}
