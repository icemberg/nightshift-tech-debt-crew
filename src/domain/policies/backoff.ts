import { TransientError } from '../errors.ts';
import type { Clock } from '../ports/clock.ts';

// The one retry rule (ARCHITECTURE.md §20), shared by the use cases and RetryingHttpClient.

/** Tries in all, the first included. */
export const MAX_TRIES = 3;
export const BASE_DELAY_MS = 2_000;
export const MAX_DELAY_MS = 30_000;

/** A try that failed and will be followed by another. */
export interface ScheduledRetry {
  readonly error: TransientError;
  /** The number of the try to come: 2 after the first failure. */
  readonly nextTry: number;
  readonly delayMs: number;
}

export interface BackoffOptions {
  readonly clock: Clock;
  /** Returns a number in [0, 1), like Math.random; injected so tests are deterministic. */
  readonly random: () => number;
  /** Runs before each wait, e.g. to log it. */
  readonly onRetry?: ((retry: ScheduledRetry) => Promise<void>) | undefined;
  /** Runs after each wait, before the new try. An error it throws ends the retrying. */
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
 * Runs `work`, retrying a TransientError up to MAX_TRIES tries in all and waiting through the clock.
 * Any other error, and the last TransientError, is thrown on.
 */
export async function withBackoff<T>(options: BackoffOptions, work: () => Promise<T>): Promise<T> {
  for (let tryNumber = 1; ; tryNumber += 1) {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof TransientError) || tryNumber >= MAX_TRIES) {
        throw error;
      }
      const delayMs = backoffMs(tryNumber, options.random);
      await options.onRetry?.({ error, nextTry: tryNumber + 1, delayMs });
      await options.clock.wait(delayMs);
      await options.beforeRetry?.();
    }
  }
}
