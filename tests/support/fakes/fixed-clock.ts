import type { Clock } from '../../../src/domain/ports/clock.ts';
import { NOW } from '../domain.ts';
import { settle } from './settle.ts';

/** A Clock that moves only when told to. `wait` moves it at once, so tests never sleep. */
export class FixedClock implements Clock {
  private current: number;

  public constructor(start: Date = NOW) {
    this.current = start.getTime();
  }

  public now(): Date {
    return new Date(this.current);
  }

  public wait(ms: number): Promise<void> {
    return settle(() => {
      this.advance(Math.max(0, ms));
    });
  }

  public advance(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) {
      throw new RangeError(`FixedClock cannot move by ${String(ms)} ms`);
    }
    this.current += ms;
  }
}
