import { DomainError, RateLimitedError } from '../errors.ts';

// These come from the target repository or from one odd answer, so the next task may go well.
const NEVER_COUNTED: ReadonlySet<string> = new Set([
  'TREE_CHANGED',
  'NOTHING_TO_COMMIT',
  'DIFF_UNREADABLE',
  'INVALID_RESPONSE',
  'REMOTE_BRANCH_MOVED',
]);

/** False for an error that says nothing about the world outside: a rule of the crew, or a rate limit. */
export function countsForBreaker(error: unknown): boolean {
  const isOurs = error instanceof DomainError || error instanceof RateLimitedError;
  const code = error instanceof Error && 'code' in error ? String(error.code) : '';
  return !isOurs && !NEVER_COUNTED.has(code);
}

/**
 * Stops new work after too many infrastructure failures in a row (ARCHITECTURE.md §20), so a night does not
 * burn its budget while a provider is down. It never closes again: a person restarts the shift.
 */
export class CircuitBreaker {
  readonly #maxConsecutiveFailures: number;
  #failures = 0;

  public constructor(maxConsecutiveFailures: number) {
    this.#maxConsecutiveFailures = maxConsecutiveFailures;
  }

  public get isOpen(): boolean {
    return this.#failures >= this.#maxConsecutiveFailures;
  }

  public recordFailure(): void {
    this.#failures += 1;
  }

  /** Work that reached its end, whatever it found, proves that the outside world answers again. */
  public recordSuccess(): void {
    if (!this.isOpen) {
      this.#failures = 0;
    }
  }
}
