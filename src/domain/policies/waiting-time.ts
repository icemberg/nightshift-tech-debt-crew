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

/**
 * How long the shift only waited for the world outside between two moments: for an outage, or as long as a
 * rate limit asked. Time that no deadline of the crew may count.
 */
export function waitedMsSince(events: readonly RunEvent[], since: Date, now: Date): number {
  const clip = (from: number, to: number): number =>
    Math.max(0, Math.min(to, now.getTime()) - Math.max(from, since.getTime()));
  let waited = 0;
  let downSince: number | undefined;
  for (const [index, { event, ts, data }] of events.entries()) {
    const at = Date.parse(ts);
    if (event === RATE_LIMIT_WAITING_EVENT && typeof data.waitMs === 'number') {
      const cut = events.slice(index + 1).find((later) => BREAKS_OFF.has(later.event));
      const cutAt = cut === undefined ? Infinity : Date.parse(cut.ts);
      waited += clip(at, Math.min(at + data.waitMs, cutAt));
    } else if (event === SHIFT_WAITING_EVENT) {
      downSince = at;
    } else if (downSince !== undefined && OUTAGE_ENDS.has(event)) {
      waited += clip(downSince, at);
      downSince = undefined;
    }
  }
  return waited + (downSince === undefined ? 0 : clip(downSince, now.getTime()));
}
