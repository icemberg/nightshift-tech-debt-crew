import type { RunEvent } from '../ports/run-log.ts';
import { SHIFT_RESUMED_EVENT } from './budget.ts';
import { RATE_LIMIT_WAITING_EVENT } from './rate-limit.ts';
import { SCOUT_SELECTED_EVENT, SCOUT_STARTED_EVENT } from './scout-round.ts';
import { SHIFT_NOT_RESUMED_EVENT, SHIFT_STARTED_EVENT } from './shift-history.ts';
import { SHIFT_WAITING_EVENT, waitedMsSince } from './waiting-time.ts';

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
const WAITS: ReadonlySet<string> = new Set([SHIFT_WAITING_EVENT, RATE_LIMIT_WAITING_EVENT]);

/** Undefined for a night in which no shift ran. */
export function nightTimes(events: readonly RunEvent[]): NightTimes | undefined {
  const start = events.find(({ event }) => BEGINS.has(event));
  if (start === undefined) {
    return undefined;
  }
  // The report itself is no part of the night: a second look at the same night must say the same. Neither is
  // `resume` giving up, long after the shift broke off.
  const end =
    events.findLast(
      ({ event }) => !event.startsWith('report.') && event !== SHIFT_NOT_RESUMED_EVENT,
    ) ?? start;
  const rounds = countRounds(events);
  return Object.freeze({
    startedAt: start.ts,
    endedAt: end.ts,
    scoutRounds: rounds.started,
    lostScoutRounds: rounds.started - rounds.finished,
    waits: events.filter(({ event }) => WAITS.has(event)).length,
    waitedMs: waitedMsSince(events, new Date(start.ts), new Date(end.ts)),
  });
}

function countRounds(events: readonly RunEvent[]): { started: number; finished: number } {
  const rounds = { started: 0, finished: 0 };
  let isOpen = false;
  for (const { event } of events) {
    if (event === SCOUT_STARTED_EVENT) {
      rounds.started += 1;
      isOpen = true;
    } else if (event === SCOUT_SELECTED_EVENT && isOpen) {
      rounds.finished += 1;
      isOpen = false;
    }
  }
  return rounds;
}
