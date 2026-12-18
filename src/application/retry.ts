import { withBackoff, type ScheduledRetry } from '../domain/policies/backoff.ts';
import type { Clock } from '../domain/ports/clock.ts';
import type { RunLog } from '../domain/ports/run-log.ts';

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
 * Runs one step of a use case under the shared retry rule (`withBackoff`), logging each retry. The
 * last TransientError, and any other error, is thrown on.
 */
export async function retryTransient<T>(
  context: RetryContext,
  step: RetryStep,
  work: () => Promise<T>,
): Promise<T> {
  const { clock, random, runLog } = context;
  const onRetry = ({ error, nextTry, delayMs }: ScheduledRetry): Promise<void> =>
    runLog.append({
      level: 'warn',
      event: 'retry.scheduled',
      taskKey: step.taskKey,
      data: { step: step.name, code: error.code, nextTry, delayMs },
    });
  return withBackoff({ clock, random, onRetry, beforeRetry: step.beforeRetry }, work);
}
