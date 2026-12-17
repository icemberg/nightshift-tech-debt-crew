export const TASK_STATUSES = [
  'QUEUED',
  'FIXING',
  'FIXED',
  'AWAITING_GATE',
  'READY',
  'MERGED',
  'RETRYABLE',
  'NEEDS_HUMAN',
  'SKIPPED',
] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];

/** Statuses that no event can leave. */
export const TERMINAL_STATUSES: readonly TaskStatus[] = Object.freeze([
  'MERGED',
  'NEEDS_HUMAN',
  'SKIPPED',
]);

/**
 * Statuses with nothing left for the crew to do tonight. READY is settled but not terminal: with
 * auto-merge off it waits for a human, and `merged` or `escalate` can still move it on.
 */
export const SETTLED_STATUSES: readonly TaskStatus[] = Object.freeze([
  'READY',
  'MERGED',
  'NEEDS_HUMAN',
  'SKIPPED',
]);

/** True when the shift loop has nothing left to do for a task in this status tonight. */
export function isSettled(status: TaskStatus): boolean {
  return SETTLED_STATUSES.includes(status);
}
