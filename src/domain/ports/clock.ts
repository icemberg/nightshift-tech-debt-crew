/**
 * The current time, and waiting (adapters: SystemClock; tests use FixedClock, which waits
 * instantly). Code never reads the system time or sets timers itself.
 *
 * - Errors: none.
 * - Idempotent: `now` is read only and never goes backwards.
 * - Timeout: `wait(ms)` resolves once at least `ms` milliseconds have passed on this clock.
 */
export interface Clock {
  now(): Date;
  wait(ms: number): Promise<void>;
}
