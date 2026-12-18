import type { Clock } from '../../../src/domain/ports/clock.ts';
import type { RunEvent, RunEventInput, RunLog } from '../../../src/domain/ports/run-log.ts';
import { settle } from './settle.ts';

/** A RunLog in an array, stamping each event with the clock's time. */
export class InMemoryRunLog implements RunLog {
  private readonly events: RunEvent[] = [];
  private readonly clock: Clock;

  public constructor(clock: Clock) {
    this.clock = clock;
  }

  public append(event: RunEventInput): Promise<void> {
    return settle(() => {
      this.events.push(Object.freeze({ ...event, ts: this.clock.now().toISOString() }));
    });
  }

  public readAll(): Promise<readonly RunEvent[]> {
    return settle(() => Object.freeze([...this.events]));
  }

  /** The event names in order, for short assertions. */
  public names(): readonly string[] {
    return this.events.map((event) => event.event);
  }
}
