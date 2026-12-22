import type { RunEvent } from '../ports/run-log.ts';
import { SHIFT_RESUMED_EVENT } from './budget.ts';
import { RATE_LIMIT_WAITING_EVENT } from './rate-limit.ts';
import { SHIFT_STOPPED_EVENT } from './shift-history.ts';

/** Logged when something outside is down and the shift waits for it: `data: { down, code }`. */
export const SHIFT_WAITING_EVENT = 'shift.waiting';
/** Logged when it is back: `data: { downMs, services }`. */
export const SHIFT_CONTINUED_EVENT = 'shift.continued';
/** Logged when it was still down at SHIFT_END_TIME: `data: { downMs, services }`. */
export const SHIFT_WAITING_ENDED_EVENT = 'shift.waiting_ended';

/** The crew crashed, or was stopped, so nothing it waited for goes on. */
const BREAKS_OFF: ReadonlySet<string> = new Set([SHIFT_RESUMED_EVENT, SHIFT_STOPPED_EVENT]);

const OUTAGE_ENDS: ReadonlySet<string> = new Set([
  SHIFT_CONTINUED_EVENT,
  SHIFT_WAITING_ENDED_EVENT,
  ...BREAKS_OFF,
]);

/** One time in which the shift only waited for the world outside. */
export interface Wait {
  readonly kind: 'OUTAGE' | 'RATE_LIMIT';
  /** In milliseconds, as `Date.getTime`. */
  readonly from: number;
  /** Undefined while an outage lasts. */
  readonly to: number | undefined;
  /** What did not answer, or set the limit. */
  readonly services: readonly string[];
}

/** Every wait, in the order they began. A rate limit lasts as long as it asked, unless the crew broke off. */
export function waitsIn(events: readonly RunEvent[]): readonly Wait[] {
  return events.flatMap(({ event, ts, data }, index): readonly Wait[] => {
    const from = Date.parse(ts);
    const endAfter = (ends: ReadonlySet<string>): number | undefined => {
      const end = events.slice(index + 1).find((later) => ends.has(later.event));
      return end === undefined ? undefined : Date.parse(end.ts);
    };
    if (event === RATE_LIMIT_WAITING_EVENT && typeof data.waitMs === 'number') {
      const to = Math.min(from + data.waitMs, endAfter(BREAKS_OFF) ?? Infinity);
      return [{ kind: 'RATE_LIMIT', from, to, services: namesIn([data.service]) }];
    }
    return event === SHIFT_WAITING_EVENT
      ? [{ kind: 'OUTAGE', from, to: endAfter(OUTAGE_ENDS), services: namesIn(data.down) }]
      : [];
  });
}

function namesIn(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.filter((name) => typeof name === 'string') : [];
}

/**
 * How long the shift only waited for the world outside between two moments: for an outage, or as long as a
 * rate limit asked. Time that no deadline of the crew may count.
 */
export function waitedMsSince(events: readonly RunEvent[], since: Date, now: Date): number {
  return waitsIn(events).reduce((waited, { from, to = now.getTime() }) => {
    const ms = Math.min(to, now.getTime()) - Math.max(from, since.getTime());
    return waited + Math.max(0, ms);
  }, 0);
}
