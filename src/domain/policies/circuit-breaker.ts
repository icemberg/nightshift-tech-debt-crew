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
