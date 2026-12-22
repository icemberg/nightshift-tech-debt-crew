import { PermanentError, RateLimitedError } from '../domain/errors.ts';
import {
  RATE_LIMIT_OUTLASTS_SHIFT,
  RATE_LIMIT_WAITING_EVENT,
} from '../domain/policies/rate-limit.ts';
import type { Clock } from '../domain/ports/clock.ts';
import type { RunLog } from '../domain/ports/run-log.ts';

export interface RateLimitWaiterOptions {
  readonly clock: Clock;
  readonly runLog: RunLog;
  /** SHIFT_END_TIME, or another end of the caller's: no long wait goes past it. */
  readonly endsAt: Date;
  /** The event for each wait, when it is no wait of the shift. */
  readonly event?: string | undefined;
  /** The task the calls are for, when that is known. */
  readonly taskKey?: (() => string | undefined) | undefined;
}

/** Makes a call to a service, and makes it again after every wait the service asks for. */
export type WaitAsAsked = <T>(call: () => Promise<T>) => Promise<T>;

/** A wait this short may go past the end, so that a task in progress can still finish. */
const SHORT_WAIT_MS = 30_000;
const MAX_CALLS_AFTER_END = 3;

/**
 * The one place that waits for a rate limit (ARCHITECTURE.md §20): exactly as long as asked, however often,
 * and never as a failure. Throws PermanentError RATE_LIMIT_OUTLASTS_SHIFT for a wait the shift has no time for.
 */
export function rateLimitWaiter(options: RateLimitWaiterOptions): WaitAsAsked {
  return async (call) => {
    for (let callsAfterEnd = 0; ;) {
      try {
        return await call();
      } catch (error) {
        if (!(error instanceof RateLimitedError)) {
          throw error;
        }
        const leftMs = options.endsAt.getTime() - options.clock.now().getTime();
        callsAfterEnd += leftMs <= 0 ? 1 : 0;
        const isTooLong = error.waitMs > SHORT_WAIT_MS && error.waitMs > leftMs;
        if (isTooLong || callsAfterEnd >= MAX_CALLS_AFTER_END) {
          throw outlasts(error);
        }
        await waitFor(error, options);
      }
    }
  };
}

async function waitFor(limit: RateLimitedError, options: RateLimitWaiterOptions): Promise<void> {
  const { service, waitMs, context } = limit;
  const data = { ...context, service, waitMs };
  const taskKey = options.taskKey?.();
  const { event = RATE_LIMIT_WAITING_EVENT, runLog } = options;
  await runLog.append({ level: 'warn', event, taskKey, data });
  await options.clock.wait(waitMs);
}

function outlasts(limit: RateLimitedError): PermanentError {
  const { service, waitMs, context, message } = limit;
  const text = `${message}, which is past SHIFT_END_TIME`;
  return new PermanentError(RATE_LIMIT_OUTLASTS_SHIFT, text, {
    context: { ...context, service, waitMs },
  });
}
