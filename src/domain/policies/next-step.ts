import type { FixTaskState } from '../model/fix-task.ts';
import type { TaskStatus } from '../model/task-status.ts';

/** FIX starts or resumes an attempt; VERIFY checks its commit, or decides what to do after a failure. */
export type NextStep = 'FIX' | 'VERIFY';

const STEP_AT: ReadonlyMap<TaskStatus, NextStep> = new Map<TaskStatus, NextStep>([
  ['QUEUED', 'FIX'],
  ['FIXING', 'FIX'],
  ['FIXED', 'VERIFY'],
  ['AWAITING_GATE', 'VERIFY'],
  ['RETRYABLE', 'VERIFY'],
]);

/** The step a task in this status needs, or undefined when the crew is done with it. */
export function nextStepOf(status: TaskStatus): NextStep | undefined {
  return STEP_AT.get(status);
}

/** How often the Verifier may hand one issue back to the Fixer. */
export const MAX_HANDBACKS = 1;

/**
 * True while the Verifier may send the task back for another attempt. Every attempt after the first came
 * from a handoff, so the attempts count them, also across a restart. RETRYABLE means that
 * MAX_ATTEMPTS_PER_TASK allows one more.
 */
export function mayHandBack(task: Pick<FixTaskState, 'status' | 'attempts'>): boolean {
  return task.status === 'RETRYABLE' && task.attempts.length <= MAX_HANDBACKS;
}
