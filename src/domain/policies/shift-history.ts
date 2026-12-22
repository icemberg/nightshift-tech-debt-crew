import type { RunEvent } from '../ports/run-log.ts';
import { recoveredCrashes, SHIFT_RESUMED_EVENT } from './budget.ts';
import { SCOUT_SELECTED_EVENT, SCOUT_STARTED_EVENT } from './scout-round.ts';

export const SHIFT_STARTED_EVENT = 'shift.started';
export const SHIFT_ENDED_EVENT = 'shift.ended';
/** Logged when a person stops the shift: `data: { by }`. */
export const SHIFT_STOPPED_EVENT = 'shift.stopped';
/** Logged before a shift goes on, when a crash had left something behind: `data: { fixerRuns, gitSettings }`. */
export const SHIFT_CLEANED_UP_EVENT = 'shift.cleaned_up';

/** Logged once when `resume` gives up for the night: `data: { resumes }`. */
export const SHIFT_NOT_RESUMED_EVENT = 'shift.not_resumed';

/** Logged when the shift takes a task, and when it is done with it for now. */
export const TASK_TAKEN_EVENT = 'task.taken';
export const TASK_LEFT_EVENT = 'task.left';

/** How often one piece of work is taken up again after a crash. It may be what brings the crew down. */
export const MAX_RESUMES = 2;

/**
 * How often `resume` goes on in one night, whatever broke off: a crash outside a task or a Scout round, such as in
 * the report, has no count of its own and would repeat until morning. Two tasks that each crash the crew until a
 * human gets them still fit.
 */
export const MAX_NIGHT_RESUMES = 6;

export function isResumeCapReached(events: readonly RunEvent[]): boolean {
  return recoveredCrashes(events) >= MAX_NIGHT_RESUMES;
}

/**
 * How the night's last shift went. CUT_SHORT: it began and nothing says how it ended, so it crashed, was killed
 * or lost its machine. STOPPED: a person asked for it, so only a person starts it again.
 */
export type LastShift = 'NONE' | 'ENDED' | 'STOPPED' | 'CUT_SHORT';

const STATE_AFTER: ReadonlyMap<string, LastShift> = new Map<string, LastShift>([
  [SHIFT_STARTED_EVENT, 'CUT_SHORT'],
  [SHIFT_RESUMED_EVENT, 'CUT_SHORT'],
  [SHIFT_STOPPED_EVENT, 'STOPPED'],
  [SHIFT_ENDED_EVENT, 'ENDED'],
]);

export function lastShift(events: readonly RunEvent[]): LastShift {
  const last = events.findLast(({ event }) => STATE_AFTER.has(event));
  return STATE_AFTER.get(last?.event ?? '') ?? 'NONE';
}

const WORK_ENDS: ReadonlySet<string> = new Set([
  SCOUT_SELECTED_EVENT,
  TASK_LEFT_EVENT,
  SHIFT_STOPPED_EVENT,
  SHIFT_ENDED_EVENT,
]);

/** How many crashes cut this task short tonight, or the last Scout round when no task is named. */
export function crashesDuring(events: readonly RunEvent[], key?: string): number {
  let isAtWork = false;
  let crashes = 0;
  for (const { event, taskKey } of events) {
    if (event === SCOUT_STARTED_EVENT) {
      isAtWork = key === undefined;
      // Every round is a piece of work of its own, while a task keeps its count.
      crashes = isAtWork ? 0 : crashes;
    } else if (event === TASK_TAKEN_EVENT) {
      isAtWork = key !== undefined && taskKey === key;
    } else if (WORK_ENDS.has(event)) {
      isAtWork = false;
    } else if (event === SHIFT_RESUMED_EVENT && isAtWork) {
      crashes += 1;
    }
  }
  return crashes;
}
