import { IllegalTransitionError } from '../errors.ts';
import type { FixDescription } from '../model/fix-description.ts';
import type { HandOverCause } from '../model/hand-over-cause.ts';
import type { TaskStatus } from '../model/task-status.ts';

/** Everything that can happen to a task. Each payload carries what the task records. */
export type TaskEvent =
  | { readonly type: 'start_fix' }
  | { readonly type: 'skip'; readonly reason: string }
  | {
      readonly type: 'fix_committed';
      readonly changedFiles: readonly string[];
      readonly commitSha: string;
    }
  /** Adds what the Fixer says about the commit; the task stays where it is. */
  | { readonly type: 'fix_described'; readonly description: FixDescription }
  | { readonly type: 'fix_failed'; readonly feedback: string }
  | { readonly type: 'limits_exceeded'; readonly feedback: string }
  | {
      readonly type: 'pr_opened';
      readonly pullRequestUrl: string;
      readonly pullRequestNumber: number;
    }
  | { readonly type: 'tests_failed'; readonly feedback: string }
  | { readonly type: 'gate_passed' }
  | { readonly type: 'gate_failed'; readonly feedback: string }
  | { readonly type: 'gate_timed_out'; readonly reason: string }
  | { readonly type: 'merged' }
  | { readonly type: 'retry' }
  /** `cause` is `fix` unless it says otherwise. */
  | {
      readonly type: 'escalate';
      readonly reason: string;
      readonly cause?: HandOverCause | undefined;
    };

export type TaskEventType = TaskEvent['type'];

export const TASK_EVENT_TYPES: readonly TaskEventType[] = Object.freeze([
  'start_fix',
  'skip',
  'fix_committed',
  'fix_described',
  'fix_failed',
  'limits_exceeded',
  'pr_opened',
  'tests_failed',
  'gate_passed',
  'gate_failed',
  'gate_timed_out',
  'merged',
  'retry',
  'escalate',
]);

export interface TransitionRule {
  readonly from: TaskStatus;
  readonly event: TaskEventType;
  readonly to: TaskStatus;
}

const ESCALATABLE: readonly TaskStatus[] = [
  'QUEUED',
  'FIXING',
  'FIXED',
  'AWAITING_GATE',
  'READY',
  'RETRYABLE',
];

/**
 * The task lifecycle from ARCHITECTURE.md §5.2, as data. Any (status, event) pair not listed is
 * illegal. `escalate` from READY covers a merge that fails after the gate passed.
 */
export const TRANSITION_TABLE: readonly TransitionRule[] = Object.freeze([
  rule('QUEUED', 'start_fix', 'FIXING'),
  rule('QUEUED', 'skip', 'SKIPPED'),
  rule('FIXING', 'fix_committed', 'FIXED'),
  rule('FIXING', 'fix_failed', 'RETRYABLE'),
  rule('FIXING', 'limits_exceeded', 'SKIPPED'),
  rule('FIXED', 'fix_described', 'FIXED'),
  rule('FIXED', 'pr_opened', 'AWAITING_GATE'),
  rule('FIXED', 'tests_failed', 'RETRYABLE'),
  rule('AWAITING_GATE', 'gate_passed', 'READY'),
  rule('AWAITING_GATE', 'gate_failed', 'RETRYABLE'),
  rule('AWAITING_GATE', 'gate_timed_out', 'NEEDS_HUMAN'),
  rule('READY', 'merged', 'MERGED'),
  rule('RETRYABLE', 'retry', 'QUEUED'),
  ...ESCALATABLE.map((from) => rule(from, 'escalate', 'NEEDS_HUMAN')),
]);

/** Events that lead to a new attempt: allowed only while attempts remain. */
const ATTEMPT_GUARDED: ReadonlySet<TaskEventType> = new Set<TaskEventType>(['start_fix', 'retry']);

const TARGETS: ReadonlyMap<string, TaskStatus> = new Map(
  TRANSITION_TABLE.map((entry) => [pairKey(entry.from, entry.event), entry.to]),
);

/** What the state machine needs to know about a task to decide a transition. */
export interface TransitionState {
  readonly taskKey: string;
  readonly status: TaskStatus;
  readonly attemptsUsed: number;
  readonly maxAttempts: number;
}

/**
 * The status a task moves to on this event.
 *
 * @throws IllegalTransitionError when the table has no such transition, or when the event would
 *   start another attempt after all attempts are used.
 */
export function nextStatus(state: TransitionState, event: TaskEventType): TaskStatus {
  const target = TARGETS.get(pairKey(state.status, event));
  if (target === undefined) {
    throw refusal(state, event, 'not in the transition table');
  }
  if (ATTEMPT_GUARDED.has(event) && state.attemptsUsed >= state.maxAttempts) {
    throw refusal(state, event, 'no attempts left');
  }
  return target;
}

function rule(from: TaskStatus, event: TaskEventType, to: TaskStatus): TransitionRule {
  return Object.freeze({ from, event, to });
}

function pairKey(status: TaskStatus, event: TaskEventType): string {
  return `${status} ${event}`;
}

function refusal(
  state: TransitionState,
  event: TaskEventType,
  reason: string,
): IllegalTransitionError {
  const message = `Task ${state.taskKey} cannot take "${event}" from ${state.status}: ${reason}.`;
  return new IllegalTransitionError(message, {
    taskKey: state.taskKey,
    from: state.status,
    event,
    reason,
  });
}
