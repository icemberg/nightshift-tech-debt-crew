import type { Clock } from '../../domain/ports/clock.ts';

/** The longest delay one Node timer takes; a longer one would fire at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * The Clock of this machine. It follows the system time forwards. When the system time is set back, it
 * keeps running at normal speed instead, so it never goes back and no wait hangs until the system time
 * has caught up.
 */
export class SystemClock implements Clock {
  #lastMs = Date.now();
  /** When `#lastMs` was read, on a timer that corrections of the system time do not touch. */
  #readAt = performance.now();

  public now(): Date {
    const readAt = performance.now();
    this.#lastMs = Math.max(Date.now(), this.#lastMs + readAt - this.#readAt);
    this.#readAt = readAt;
    return new Date(this.#lastMs);
  }

  /** Looks at the clock again after each timer, as a timer can fire early or be too short. */
  public async wait(ms: number): Promise<void> {
    const end = this.now().getTime() + ms;
    for (let left = ms; left > 0; left = end - this.now().getTime()) {
      await timer(Math.min(Math.ceil(left), MAX_TIMER_MS));
    }
  }
}

function timer(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
