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

const OUTAGE_ENDS: ReadonlySet<string> = new Set([
  SHIFT_CONTINUED_EVENT,
  SHIFT_WAITING_ENDED_EVENT,
  // The crew crashed, or was stopped, while it waited.
  SHIFT_RESUMED_EVENT,
  SHIFT_STOPPED_EVENT,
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
  for (const { event, ts, data } of events) {
    const at = Date.parse(ts);
    if (event === RATE_LIMIT_WAITING_EVENT && typeof data.waitMs === 'number') {
      waited += clip(at, at + data.waitMs);
    } else if (event === SHIFT_WAITING_EVENT) {
      downSince = at;
    } else if (downSince !== undefined && OUTAGE_ENDS.has(event)) {
      waited += clip(downSince, at);
      downSince = undefined;
    }
  }
  return waited + (downSince === undefined ? 0 : clip(downSince, now.getTime()));
}
