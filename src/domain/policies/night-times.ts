import type { RunEvent } from '../ports/run-log.ts';
import { SHIFT_RESUMED_EVENT } from './budget.ts';
import { scoutRounds } from './scout-round.ts';
import { SHIFT_NOT_RESUMED_EVENT, SHIFT_STARTED_EVENT } from './shift-history.ts';
import { waitedMsSince, waitsIn } from './waiting-time.ts';

/** How a night went on the clock, read from its run log. */
export interface NightTimes {
  /** ISO dates: the start of the first shift, and the last sign of life before the report. */
  readonly startedAt: string;
  readonly endedAt: string;
  readonly scoutRounds: number;
  /** The rounds that never finished, so they queued less than they could. */
  readonly lostScoutRounds: number;
  /** Waits for an outage or a rate limit, and how long they took together. */
  readonly waits: number;
  readonly waitedMs: number;
}

const BEGINS: ReadonlySet<string> = new Set([SHIFT_STARTED_EVENT, SHIFT_RESUMED_EVENT]);

/** Undefined for a night in which no shift ran. */
export function nightTimes(events: readonly RunEvent[]): NightTimes | undefined {
  const start = events.find(({ event }) => BEGINS.has(event));
  if (start === undefined) {
    return undefined;
  }
  const end = lastSignOfLife(events) ?? start;
  const rounds = scoutRounds(events);
  return Object.freeze({
    startedAt: start.ts,
    endedAt: end.ts,
    scoutRounds: rounds.length,
    lostScoutRounds: rounds.filter(({ isFinished }) => !isFinished).length,
    waits: waitsIn(events).length,
    waitedMs: waitedMsSince(events, new Date(start.ts), new Date(end.ts)),
  });
}

/**
 * The last event of the night. The report itself is no part of it: a second look at the same night must say the
 * same. Neither is `resume` giving up, long after the shift broke off.
 */
export function lastSignOfLife(events: readonly RunEvent[]): RunEvent | undefined {
  return events.findLast(
    ({ event }) => !event.startsWith('report.') && event !== SHIFT_NOT_RESUMED_EVENT,
  );
}
