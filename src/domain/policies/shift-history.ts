import type { RunEvent } from '../ports/run-log.ts';
import { SHIFT_RESUMED_EVENT } from './budget.ts';

export const SHIFT_STARTED_EVENT = 'shift.started';
export const SHIFT_ENDED_EVENT = 'shift.ended';

const SHIFT_EVENTS: ReadonlySet<string> = new Set([
  SHIFT_STARTED_EVENT,
  SHIFT_RESUMED_EVENT,
  SHIFT_ENDED_EVENT,
]);

/** True when the night's last shift began and never ended: it crashed, was killed or was stopped. */
export function wasCutShort(events: readonly RunEvent[]): boolean {
  const last = events.findLast(({ event }) => SHIFT_EVENTS.has(event));
  return last !== undefined && last.event !== SHIFT_ENDED_EVENT;
}
