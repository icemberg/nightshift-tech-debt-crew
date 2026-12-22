import type { RunEvent } from '../ports/run-log.ts';

/** Logged when a Scout round starts: `data: { tasksBefore }`, the number of tasks in the ledger then. */
export const SCOUT_STARTED_EVENT = 'scout.started';

/** Logged when a Scout round has queued what it could. A round without it was cut short, or failed. */
export const SCOUT_SELECTED_EVENT = 'scout.selected';

/** Logged when a Scout round broke off with an error: `data: { code, error }`. */
export const SCOUT_FAILED_EVENT = 'scout.failed';

/** One round as the log tells it. */
export interface LoggedRound {
  readonly startedAt: string;
  readonly isFinished: boolean;
  /** The data of its SCOUT_FAILED_EVENT, when it has one. */
  readonly failure: RunEvent['data'] | undefined;
}

/** Every round of the night, in order. One that a crash cut short and a resume finished counts once. */
export function scoutRounds(events: readonly RunEvent[]): readonly LoggedRound[] {
  const rounds: LoggedRound[] = [];
  for (const { event, ts, data } of events) {
    const open = rounds.at(-1);
    if (event === SCOUT_STARTED_EVENT) {
      rounds.push({ startedAt: ts, isFinished: false, failure: undefined });
    } else if (open?.isFinished === false && event === SCOUT_SELECTED_EVENT) {
      rounds.splice(-1, 1, { ...open, isFinished: true });
    } else if (open?.isFinished === false && event === SCOUT_FAILED_EVENT) {
      rounds.splice(-1, 1, { ...open, failure: data });
    }
  }
  return rounds;
}

export interface ScoutRound {
  /** In milliseconds, as `Date.getTime`. */
  readonly startedAt: number;
  readonly tasksBefore: number;
  readonly isFinished: boolean;
}

/** The night's last Scout round, or undefined before the first one. */
export function lastScoutRound(events: readonly RunEvent[]): ScoutRound | undefined {
  const start = events.findLast(({ event }) => event === SCOUT_STARTED_EVENT);
  if (start === undefined) {
    return undefined;
  }
  const last = events.findLast(
    ({ event }) => event === SCOUT_STARTED_EVENT || event === SCOUT_SELECTED_EVENT,
  );
  return Object.freeze({
    startedAt: Date.parse(start.ts),
    tasksBefore: countIn(start.data.tasksBefore),
    isFinished: last?.event === SCOUT_SELECTED_EVENT,
  });
}

/**
 * How many more issues the last round may queue under MAX_TASKS_PER_SCOUT, when the ledger holds
 * `taskCount` tasks. What a round has queued is read from the ledger, which is saved before the log, so a
 * crash loses no count. With no round logged, every task of the night counts.
 */
export function roomInRound(
  events: readonly RunEvent[],
  taskCount: number,
  maxTasksPerScout: number,
): number {
  const queued = Math.max(0, taskCount - (lastScoutRound(events)?.tasksBefore ?? 0));
  return Math.max(0, maxTasksPerScout - queued);
}

/** An unusable count reads as 0, the strictest choice: every task then counts against the round. */
function countIn(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0;
}
